/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/orders/[id]/convert-to-invoice
 *
 * Runtime audit 2026-12-29 (workflow gap G5): the orders list had a "Create Invoice"
 * button that opened the *order* create modal, so an order could never become an
 * invoice. This mirrors quotes/[id]/convert-to-invoice: the order row is locked, a
 * second conversion answers 409 with the existing invoice, the lines are copied, and
 * the order and invoice point at each other.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { orders, orderLineItems, invoices, invoiceLineItems, activities } from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { logAudit } from '@/lib/audit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { z } from 'zod';
import { withApiRoute } from '@/lib/api/with-api-route';

type Outcome =
  | { kind: 'not_found' }
  | { kind: 'already'; invoiceId: string }
  | { kind: 'cancelled' }
  | { kind: 'created'; invoice: typeof invoices.$inferSelect; order: typeof orders.$inferSelect };

const NOT_INVOICEABLE = new Set(['cancelled', 'refunded']);

const convertOrderBodySchema = z.object({ due_date: z.string().date().optional() }).strict();

export const POST = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'orders', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'invoices.create');
    if (deny) return deny;

    const { id } = await params;
    if (!id) return NextResponse.json({ error: 'Order ID required' }, { status: 400 });

    // An empty body is fine (the due date defaults to 30 days); a malformed one is a 400.
    let raw: unknown = {};
    try {
      raw = await readJsonBody(req);
    } catch {
      raw = {};
    }
    const validated = validateBody(convertOrderBodySchema, raw ?? {});
    if (validated instanceof NextResponse) return validated;
    const dueDate = validated.data.due_date
      ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const MAX_RETRIES = 3;
    let outcome: Outcome | undefined;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        outcome = await db.transaction(async (tx): Promise<Outcome> => {
          // Lock the order first: two clicks must not produce two invoices.
          const [order] = await tx.select().from(orders)
            .where(and(eq(orders.id, id), eq(orders.tenantId, ctx.tenantId), isNull(orders.deletedAt)))
            .for('update')
            .limit(1);
          if (!order) return { kind: 'not_found' };
          if (order.invoiceId) return { kind: 'already', invoiceId: order.invoiceId };
          if (NOT_INVOICEABLE.has(order.status)) return { kind: 'cancelled' };

          // Same per-tenant numbering as every other invoice path (#1462).
          await tx.execute(sql`SELECT id FROM tenants WHERE id = ${ctx.tenantId} FOR UPDATE`);
          const [maxRow] = await tx.select({
            maxNum: sql<number>`COALESCE(MAX(
              CASE WHEN ${invoices.invoiceNumber} ~ '^INV-[0-9]+$'
              THEN CAST(SUBSTRING(${invoices.invoiceNumber} FROM 5) AS integer)
              ELSE 0 END
            ), 0)`,
          }).from(invoices).where(eq(invoices.tenantId, ctx.tenantId));
          const invoiceNumber = `INV-${String(((maxRow?.maxNum as number) ?? 0) + 1).padStart(5, '0')}`;

          // One live invoice per quote (uq_invoices_quote_id). A quote shipped as two
          // orders bills twice; only the first invoice carries the quote link, the
          // rest link the order alone instead of failing on the unique index.
          let quoteLink: string | undefined;
          if (order.quoteId) {
            const [taken] = await tx.select({ id: invoices.id }).from(invoices)
              .where(and(eq(invoices.quoteId, order.quoteId), eq(invoices.tenantId, ctx.tenantId), isNull(invoices.deletedAt)))
              .limit(1);
            if (!taken) quoteLink = order.quoteId;
          }

          const lines = await tx.select().from(orderLineItems)
            .where(and(eq(orderLineItems.orderId, id), eq(orderLineItems.tenantId, ctx.tenantId), isNull(orderLineItems.deletedAt)));

          const [inv] = await tx.insert(invoices).values([{
            tenantId: ctx.tenantId,
            createdBy: ctx.userId,
            contactId: order.contactId ?? undefined,
            companyId: order.companyId ?? undefined,
            orderId: order.id,
            quoteId: quoteLink,
            invoiceNumber,
            title: order.title ?? `Invoice for ${order.orderNumber}`,
            status: 'draft',
            issueDate: new Date().toISOString().slice(0, 10),
            dueDate,
            subtotal: order.subtotal ?? '0',
            discountType: 'fixed',
            discountValue: order.discountAmount ?? '0',
            discountAmount: order.discountAmount ?? '0',
            taxRate: '0',
            taxAmount: order.taxAmount ?? '0',
            totalAmount: order.totalAmount ?? '0',
            amountPaid: '0',
            balanceDue: order.totalAmount ?? '0',
            notes: order.notes ?? undefined,
          }]).returning();
          if (!inv) throw new Error('Failed to create invoice');

          if (lines.length > 0) {
            await tx.insert(invoiceLineItems).values(lines.map((li, idx) => ({
              tenantId: ctx.tenantId,
              invoiceId: inv.id,
              productId: li.productId ?? undefined,
              serviceId: li.serviceId ?? undefined,
              description: li.description,
              itemType: li.itemType,
              quantity: li.quantity,
              unitPrice: li.unitPrice,
              discountType: 'percentage' as const,
              discountValue: '0',
              discountAmount: '0',
              taxRate: '0',
              taxAmount: '0',
              total: li.total,
              sortOrder: li.sortOrder ?? idx,
            })));
          }

          await tx.update(orders)
            .set({ invoiceId: inv.id, updatedAt: new Date() })
            .where(and(eq(orders.id, id), eq(orders.tenantId, ctx.tenantId)));

          return { kind: 'created', invoice: inv, order };
        });
        break;
      } catch (err: unknown) {
        // A concurrent invoice took the same INV number: retry with the next one.
        const isUnique = err instanceof Error && ((err as { code?: string }).code === '23505' || err.message.includes('23505'));
        if (isUnique && attempt < MAX_RETRIES - 1) continue;
        throw err;
      }
    }

    if (!outcome) return NextResponse.json({ error: 'Failed to create invoice' }, { status: 500 });
    if (outcome.kind === 'not_found') return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    if (outcome.kind === 'already') {
      return NextResponse.json({ error: 'Order already converted to invoice', invoiceId: outcome.invoiceId }, { status: 409 });
    }
    if (outcome.kind === 'cancelled') {
      return NextResponse.json({ error: 'A cancelled or refunded order cannot be invoiced' }, { status: 409 });
    }

    const { invoice, order } = outcome;
    await db.insert(activities).values({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      entityType: 'order',
      entityId: id,
      contactId: order.contactId,
      eventType: 'order_converted',
      description: `Order ${order.orderNumber} converted to invoice ${invoice.invoiceNumber ?? ''}`,
      metadata: { order_id: id, invoice_id: invoice.id, invoice_number: invoice.invoiceNumber ?? null },
    }).catch(err => void logError({ error: err, context: 'order convert-to-invoice activity', tenantId: ctx.tenantId, level: 'warning' }));

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'order_converted_to_invoice',
      entityType: 'order',
      entityId: id,
      newData: { invoice_id: invoice.id, invoice_number: invoice.invoiceNumber },
    });

    return NextResponse.json({ ok: true, invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, totalAmount: invoice.totalAmount });
  } catch (err) {
    await logError({ error: err, context: 'tenant/orders/[id]/convert-to-invoice POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
