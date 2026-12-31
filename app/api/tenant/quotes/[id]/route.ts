/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { documentTotal, money } from '@/lib/money';
import { db } from '@/drizzle/db';
import { quotes, quoteLineItems, tenants } from '@/drizzle/schema';
import { eq, and, asc, sql, inArray, isNull } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { withConcurrencyGuard } from '@/lib/concurrency';
import { allowedFromStatus, canTransition, type OfferStatus } from '@/lib/offers';
import { transitionStatus } from '@/lib/state/transition';
import { allowedFromStatus as transitionFrom } from '@/lib/state/transitions';
import { updatedAtMs } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { updateQuoteByIdSchema } from '@/lib/api/schemas/api-c-1';
import { withApiRoute } from '@/lib/api/with-api-route';
import { withSoftDelete } from '@/lib/db/soft-delete';
import { apiFail } from '@/lib/api/api-envelope';
import { quoteCurrencyFromMetadata, workspaceCurrencyFromSettings } from '@/lib/currency';

export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'quotes.view');
    if (deny) return deny;

    const quoteId = (await params).id;

    const [row] = await db
      .select()
      .from(quotes)
      .where(
        and(
          eq(quotes.id, quoteId),
          eq(quotes.tenantId, ctx.tenantId),
          sql`${quotes.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // The offer console and the quote→order prefill both read the document's
    // lines from this response; `data` keeps its existing shape for the quote
    // detail page, and `line_items` is additive.
    const lineItems = await db
      .select()
      .from(quoteLineItems)
      .where(and(eq(quoteLineItems.quoteId, quoteId), isNull(quoteLineItems.deletedAt)))
      .orderBy(asc(quoteLineItems.sortOrder));

    // #5061: strip the tenant key from the quote and its lines.
    const { tenantId: _qtid, ...safeRow } = row as typeof row & { tenantId?: string };
    const safeLineItems = lineItems.map((li) => {
      const { tenantId: _ltid, ...safe } = li as typeof li & { tenantId?: string };
      return safe;
    });
    // #5402: the quote's own currency (metadata.currency), else the workspace's.
    // Additive, like line_items: the offer console formats amounts in it.
    const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
    const currency = quoteCurrencyFromMetadata(row.metadata, workspaceCurrencyFromSettings(tenant?.settings));
    return NextResponse.json({ data: safeRow, line_items: safeLineItems, currency });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/quotes/[id] GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const PUT = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'quotes', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'quotes.edit');
    if (deny) return deny;

    const quoteId = (await params).id;
    const validated = validateBody(updateQuoteByIdSchema, await readJsonBody(req));
    if (validated instanceof NextResponse) return validated;
    const body = validated.data;

    // Validate numeric fields.
    // #2256: reject negative money values (subtotal/tax/discount/totalAmount)
    // here, mirroring the new chk_quotes_*_nonneg DB checks, so the client
    // gets a clean 400 instead of a 500 from a CHECK violation.
    const numericFields = ['subtotal', 'discount', 'tax', 'totalAmount'] as const;
    for (const field of numericFields) {
      if (body[field] !== undefined) {
        const v = parseFloat(String(body[field]));
        if (isNaN(v)) {
          return NextResponse.json(apiFail('BAD_REQUEST', `${field} must be a valid number`), { status: 400 });
        }
        if (v < 0) {
          return NextResponse.json(apiFail('BAD_REQUEST', `${field} must be non-negative`), { status: 400 });
        }
        body[field] = v;
      }
    }

    // M-2: when the caller supplies all money components, the total must equal
    // subtotal - discount + tax. Without this a client can PATCH an arbitrary
    // totalAmount inconsistent with the line values and corrupt revenue reports.
    if (
      body.subtotal !== undefined &&
      body.totalAmount !== undefined
    ) {
      const expected = documentTotal(body.subtotal, body.discount ?? 0, body.tax ?? 0);
      if (Math.abs(expected - money(body.totalAmount)) > 0.01) {
        return NextResponse.json(
          { error: `totalAmount (${money(body.totalAmount).toFixed(2)}) is inconsistent with subtotal - discount + tax (${expected.toFixed(2)})` },
          { status: 400 },
        );
      }
    }

 
 
    const allowedFields: Partial<typeof quotes.$inferInsert> = {};
    const mutable = ['title', 'status', 'subtotal', 'discount', 'tax', 'totalAmount', 'expiresAt', 'notes', 'terms'] as const;
    for (const key of mutable) {
      // Values keep the shapes the handler always wrote (money normalised above).
      if (body[key] !== undefined) (allowedFields as Record<string, unknown>)[key] = body[key];
    }

    // Handle status-specific timestamp updates
    if (body.status === 'sent' && !body.sentAt) {
      allowedFields['sentAt'] = new Date();
    }
    if (body.status === 'accepted' && !body.acceptedAt) {
      allowedFields['acceptedAt'] = new Date();
    }
    if (body.status === 'declined' && !body.declinedAt) {
      allowedFields['declinedAt'] = new Date();
    }

    if (Object.keys(allowedFields).length === 0) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'No valid fields to update'), { status: 400 });
    }

    // #3407: `status` is a transition, not a free-text field with a vocabulary.
    // This route used to write whatever target the payload named from whatever
    // state the row happened to hold, so a late "declined" PATCH could overwrite
    // a buyer's acceptance and a cancelled/expired quote could be sent again.
    // The registry the public accept/decline routes read decides here too; the
    // from-set then rides in the WHERE below so a concurrent writer cannot
    // invalidate the read between this check and the write.
    const targetStatus = allowedFields.status;
    if (targetStatus !== undefined && typeof targetStatus !== 'string') {
      return NextResponse.json(apiFail('BAD_REQUEST', 'status must be a string'), { status: 400 });
    }

    const [existing] = await db
      .select({ id: quotes.id, status: quotes.status, updatedAt: quotes.updatedAt })
      .from(quotes)
      .where(
        and(
          eq(quotes.id, quoteId),
          eq(quotes.tenantId, ctx.tenantId),
          sql`${quotes.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    if (targetStatus !== undefined && !canTransition(existing.status, targetStatus as OfferStatus)) {
      return NextResponse.json(
        { error: `Quote cannot move from '${existing.status}' to '${targetStatus}'.` },
        { status: 409 },
      );
    }

    // #3407: a status write claims the from-set in the WHERE as well as checking
    // it above. Postgres re-evaluates the predicate under the row lock, so a
    // concurrent accept/decline/cancel that commits after the read makes this
    // update match zero rows (withConcurrencyGuard answers 409) instead of being
    // overwritten by the stale payload.
    const statusClaim = targetStatus === undefined
      ? []
      : [inArray(quotes.status, allowedFromStatus(targetStatus))];

    const [updated] = await withConcurrencyGuard(
      () => db
        .update(quotes)
        .set({
          ...allowedFields,
          updatedAt: new Date(),
          updatedBy: ctx.userId,
        })
        .where(and(eq(quotes.id, quoteId), eq(quotes.tenantId, ctx.tenantId), updatedAtMs(quotes, existing.updatedAt!), sql`${quotes.deletedAt} IS NULL`, ...statusClaim))
        .returning(),
      'Quote',
      existing.updatedAt!,
    );

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'quote.updated',
      entityType: 'quote',
      entityId: quoteId,
      metadata: { changes: allowedFields },
    });

    const { tenantId: _tenantId, ...safeUpdated } = (updated ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeUpdated });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/quotes/[id] PUT', requestMethod: 'PUT' });
    return apiError(err);
  }
});

/**
 * #2289: PATCH answered 405 while PUT worked, even though the PUT above is
 * already PATCH-semantics — it allowlist-filters the body, applies only the
 * fields present, and 400s when nothing mutable was supplied. Export the same
 * handler under the verb the REST matrix expects. No behaviour change for
 * existing PUT callers.
 */
export const PATCH = PUT;

export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'quotes', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'quotes.delete');
    if (deny) return deny;

    const quoteId = (await params).id;

    // #3407 PR-4A: the cancel-on-delete status claim belongs to the shared
    // helper and the quotes registry. The tombstone columns stay in the patch;
    // a concurrent accept/decline in the gap now loses the claim instead of
    // being overwritten by the soft-delete.
    // #4930: the tombstone patch flips deleted_at, and 0146's WITH CHECK
    // refuses that unless the transaction opts in. SET LOCAL dies at COMMIT.
    const outcome = await withSoftDelete((tx) => transitionStatus(tx, {
      table: quotes,
      id: quoteId,
      tenantId: ctx.tenantId,
      from: transitionFrom('quotes', 'cancelled'),
      to: 'cancelled',
      patch: {
        deletedAt: new Date(),
        deletedBy: ctx.userId,
      },
    }));

    if (!outcome.ok) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    const row = outcome.row as { id: string };

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'quote.deleted',
      entityType: 'quote',
      entityId: quoteId,
    });

    return NextResponse.json({ data: { id: row.id, deleted: true } });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/quotes/[id] DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});
