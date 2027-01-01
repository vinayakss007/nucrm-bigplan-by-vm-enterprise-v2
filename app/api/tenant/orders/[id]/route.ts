/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { orders } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { orderUpdateBodySchema } from '@/lib/api/schemas/rest-3';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { apiFail } from '@/lib/api/api-envelope';

// Order status state machine - defines valid transitions
// #3184: `draft` is the column default (`drizzle/schema/billing.ts`), so it is
// reachable as a real current status — without a key the lookup below returned
// `undefined` and the vet was skipped entirely, admitting ANY target from a
// brand-new order. It now mirrors `pending`, the other pre-processing state.
const VALID_TRANSITIONS: Record<string, string[]> = {
  // `draft` is the column default and `pending` is what POST writes, so both
  // pre-processing states lead to the same next states. `confirmed` used to be
  // missing as a key AND as a target: the detail page offers "Move to confirmed"
  // from a new order and the route answered 400, while an order already in
  // `confirmed` skipped the vet entirely (undefined lookup).
  draft: ['confirmed', 'processing', 'cancelled'],
  pending: ['confirmed', 'processing', 'cancelled'],
  confirmed: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  shipped: ['delivered', 'cancelled'],
  delivered: [], // terminal state
  cancelled: [], // terminal state
};

export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'orders.view');
    if (deny) return deny;

    const orderId = (await params).id;

    const [row] = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.id, orderId),
          eq(orders.tenantId, ctx.tenantId),
          sql`${orders.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // #5061: full-row read; the tenant key never leaves the API.
    const { tenantId: _tenantId, ...safeRow } = row as typeof row & { tenantId?: string };
    return NextResponse.json({ data: safeRow });
 
 
  } catch (err) {
    await logError({ error: err, context: 'orders [id] GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const PUT = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'orders', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'orders.edit');
    if (deny) return deny;

    const orderId = (await params).id;
    const parsed = validateBody(orderUpdateBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

    // Validate numeric fields.
    // #2256: money fields must be >= 0, mirroring chk_orders_subtotal_nonneg /
    // chk_orders_total_amount_nonneg etc. at the DB layer.
    const numericFields = ['totalAmount', 'subtotal', 'discount'] as const;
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

 
 
    const allowedFields: Partial<typeof orders.$inferInsert> = {};
    const mutable = ['title', 'status', 'expectedDeliveryDate', 'shippingAddress', 'shippingCity', 'shippingState', 'shippingCountry', 'shippingPostalCode', 'trackingNumber', 'shippingCarrier', 'notes', 'customerNotes'] as const;
    for (const key of mutable) {
      if (body[key] !== undefined) (allowedFields as Record<string, unknown>)[key] = body[key];
    }

    // If status is being changed, validate the transition
    // #3184: the exact status the vet above keys on, remembered so the write can
    // CLAIM it. Postgres re-evaluates the WHERE under the row lock, so a
    // concurrent transition (including a terminal delivered/cancelled landing
    // after this read) matches zero rows instead of being silently stomped.
    let claimStatus: string | null = null;
    if (body.status) {
      const [current] = await db
        .select({ id: orders.id, status: orders.status })
        .from(orders)
        .where(
          and(
            eq(orders.id, orderId),
            eq(orders.tenantId, ctx.tenantId),
            sql`${orders.deletedAt} IS NULL`
          )
        )
        .limit(1);

      if (!current) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

      claimStatus = current.status;
      const currentStatus = current.status || 'pending';
      const allowed = VALID_TRANSITIONS[currentStatus];

      if (allowed && !allowed.includes(body.status)) {
        const validOptions = allowed.length > 0 ? allowed.join(', ') : 'none (terminal state)';
        return NextResponse.json(
          { error: `Invalid status transition from '${currentStatus}' to '${body.status}'. Valid transitions from '${currentStatus}': ${validOptions}` },
          { status: 400 }
        );
      }

      // Handle status-specific timestamp updates
      if (body.status === 'shipped' && !body.shippedAt) {
        allowedFields['shippedAt'] = new Date();
      }
      if (body.status === 'delivered' && !body.deliveredAt) {
        allowedFields['deliveredAt'] = new Date();
      }
      if (body.status === 'cancelled' && !body.cancelledAt) {
        allowedFields['cancelledAt'] = new Date();
      }
    }

    if (Object.keys(allowedFields).length === 0) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'No valid fields to update'), { status: 400 });
    }

    // If we haven't already fetched the existing record (no status change), check existence
    if (!body.status) {
      const [existing] = await db
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.id, orderId),
            eq(orders.tenantId, ctx.tenantId),
            sql`${orders.deletedAt} IS NULL`
          )
        )
        .limit(1);

      if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = body.expectedUpdatedAt ?? body._updated_at;
    const guard = await concurrencyGuard(db, orders, orderId, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    }

    const [updated] = await db
      .update(orders)
      .set({
        ...allowedFields,
        updatedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(
        eq(orders.id, orderId),
        eq(orders.tenantId, ctx.tenantId),
        ...(claimStatus !== null ? [eq(orders.status, claimStatus)] : []),
      ))
      .returning();

    // Zero rows with a claimed status = someone moved the row between the vet
    // and this write. The transition is refused, nothing else lands (no audit,
    // no second write) — same honest-conflict shape as #3159/#3175.
    if (!updated && claimStatus !== null) {
      return NextResponse.json(
        { error: `Order status changed concurrently — cannot move '${claimStatus}' to '${body.status}'. Reload and retry.` },
        { status: 409 },
      );
    }

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'order.updated',
      entityType: 'order',
      entityId: orderId,
      metadata: { changes: allowedFields },
    });

    const { tenantId: _tenantId, ...safeUpdated } = (updated ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeUpdated });
 
 
  } catch (err) {
    await logError({ error: err, context: 'orders [id] PUT', requestMethod: 'PUT' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'orders', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'orders.delete');
    if (deny) return deny;

    const orderId = (await params).id;

    const [row] = await db
      .update(orders)
      .set({
        deletedAt: new Date(),
        deletedBy: ctx.userId,
      })
      .where(
        and(
          eq(orders.id, orderId),
          eq(orders.tenantId, ctx.tenantId),
          sql`${orders.deletedAt} IS NULL`
        )
      )
      .returning({ id: orders.id });

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'order.deleted',
      entityType: 'order',
      entityId: orderId,
    });

    return NextResponse.json({ data: { id: row.id, deleted: true } });
 
 
  } catch (err) {
    await logError({ error: err, context: 'orders [id] DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});
