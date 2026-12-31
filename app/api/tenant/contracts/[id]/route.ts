/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { contracts } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { contractUpdateBodySchema } from '@/lib/api/schemas/api-b-1';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contracts.view');
    if (deny) return deny;

    const contractId = (await params).id;

    const [row] = await db
      .select()
      .from(contracts)
      .where(
        and(
          eq(contracts.id, contractId),
          eq(contracts.tenantId, ctx.tenantId),
          sql`${contracts.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // #5061: full-row read; the tenant key never leaves the API.
    const { tenantId: _tenantId, ...safeRow } = row as typeof row & { tenantId?: string };
    return NextResponse.json({ data: safeRow });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/contracts/[id] GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const PUT = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'contracts', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contracts.edit');
    if (deny) return deny;

    const contractId = (await params).id;
    const parsed = validateBody(contractUpdateBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

    const allowedFields: Partial<typeof contracts.$inferInsert> = {};

    // Validate numeric fields.
    // #2256: contract value must be >= 0, mirroring chk_contracts_total_value_nonneg.
    if (body.totalValue !== undefined) {
      const v = parseFloat(String(body.totalValue));
      if (isNaN(v)) {
        return NextResponse.json(apiFail('BAD_REQUEST', 'totalValue must be a valid number'), { status: 400 });
      }
      if (v < 0) {
        return NextResponse.json(apiFail('BAD_REQUEST', 'totalValue must be non-negative'), { status: 400 });
      }
      // The numeric column takes the parsed number as before (pg serialises it).
      allowedFields.totalValue = v as unknown as string;
    }

    const mutable = ['title', 'status', 'contractType', 'startDate', 'endDate', 'terms', 'notes', 'billingFrequency'] as const;
    for (const key of mutable) {
      const value = body[key];
      if (value !== undefined) (allowedFields as Record<string, unknown>)[key] = value;
    }

    if (Object.keys(allowedFields).length === 0) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'No valid fields to update'), { status: 400 });
    }

    const [existing] = await db
      .select({ id: contracts.id, status: contracts.status })
      .from(contracts)
      .where(
        and(
          eq(contracts.id, contractId),
          eq(contracts.tenantId, ctx.tenantId),
          sql`${contracts.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = body.expectedUpdatedAt ?? body._updated_at;
    const guard = await concurrencyGuard(db, contracts, contractId, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;


    // #3189: whenever the payload carries a status, the write CLAIMS the status this
    // request read. The pre-read above is unlocked; `concurrencyGuard` is opt-in
    // (`lib/api/concurrency.ts:103` returns null with no `expectedUpdatedAt`, which
    // is the default client) and even when a client does send it, it reads
    // `updatedAt` in its own statement, so a transition landing in between still
    // passes. Postgres re-evaluates the UPDATE's WHERE under the row lock, so
    // naming the from-status there turns a stale write into zero rows instead of a
    // silent stomp — including a terminal `expired`/`terminated`/`cancelled` being
    // resurrected by an in-flight edit.
    //
    // Claimed for a same-status payload too: `{status:'active'}` against a row that
    // was terminated in the gap is exactly as much of a resurrection as
    // `{status:'renewed'}` would have been, and the vet below never runs there.
    const claimStatus: string | null =
      allowedFields.status !== undefined ? existing.status : null;

    // Validate status transition if status is being changed
    if (allowedFields.status && allowedFields.status !== existing.status) {
      const VALID_TRANSITIONS: Record<string, string[]> = {
        draft: ['active', 'cancelled'],
        active: ['suspended', 'terminated', 'expired', 'renewed'],
        suspended: ['active', 'terminated'],
        renewed: ['active'],
        // Terminal states: no transitions allowed out of these statuses
        expired: [],
        terminated: [],
        cancelled: [],
      };

      const allowed = VALID_TRANSITIONS[existing.status as string];
      if (allowed && !allowed.includes(allowedFields.status)) {
        return NextResponse.json(apiFail('BAD_REQUEST', `Invalid status transition: cannot change from '${existing.status}' to '${allowedFields.status}'`), { status: 400 });
      }
    }

    const [updated] = await db
      .update(contracts)
      .set({
        ...allowedFields,
        updatedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(
        eq(contracts.id, contractId),
        eq(contracts.tenantId, ctx.tenantId),
        // Defense-in-depth: the tenant clause stays even though RLS also enforces
        // it, as on every sibling write in this family (#3159/#3175/#3184).
        ...(claimStatus !== null ? [eq(contracts.status, claimStatus)] : []),
      ))
      .returning();

    // A claimed status and zero rows back is not a missing contract — the pre-read
    // found it. It is the race itself: someone moved this row between that read and
    // this write, so the transition is refused and nothing else lands (no
    // `contract.updated` audit, no success body).
    if (!updated && claimStatus !== null) {
      return NextResponse.json(apiFail('CONFLICT', `Contract status changed concurrently — cannot move '${claimStatus}' to '${allowedFields.status}'. Reload and retry.`), { status: 409 });
    }

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'contract.updated',
      entityType: 'contract',
      entityId: contractId,
      metadata: { changes: allowedFields },
    });

    const { tenantId: _tenantId, ...safeUpdated } = (updated ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeUpdated });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/contracts/[id] PUT', requestMethod: 'PUT' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'contracts', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contracts.delete');
    if (deny) return deny;

    const contractId = (await params).id;

    const [row] = await db
      .update(contracts)
      .set({
        deletedAt: new Date(),
        deletedBy: ctx.userId,
      })
      .where(
        and(
          eq(contracts.id, contractId),
          eq(contracts.tenantId, ctx.tenantId),
          sql`${contracts.deletedAt} IS NULL`
        )
      )
      .returning({ id: contracts.id });

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'contract.deleted',
      entityType: 'contract',
      entityId: contractId,
    });

    return NextResponse.json({ data: { id: row.id, deleted: true } });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/contracts/[id] DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});
