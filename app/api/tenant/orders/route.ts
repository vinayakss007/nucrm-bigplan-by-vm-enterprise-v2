/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiFail } from '@/lib/api/api-envelope';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createOrderSchema } from '@/lib/api/schemas';
import { parsePageLimit } from '@/lib/api/query-params';
import { db } from '@/drizzle/db';
import { orders, orderLineItems, quotes } from '@/drizzle/schema';
import { eq, and, desc, sql, count, isNull } from 'drizzle-orm';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { lineTotal, sumLineItems } from '@/lib/money';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'orders.view');
    if (deny) return deny;

    const { tenantId } = ctx;

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const contactId = searchParams.get('contactId');
    const { page, limit, offset } = parsePageLimit(searchParams);

    // Soft-deleted orders (deletedAt set by DELETE /orders/[id]) must not
    // appear in the list or inflate the pagination total (#2236).
    const whereConditions = [eq(orders.tenantId, tenantId), isNull(orders.deletedAt)];

    if (status) {
      whereConditions.push(eq(orders.status, status));
    }

    if (contactId) {
      whereConditions.push(eq(orders.contactId, contactId));
    }

    const results = await db.select().from(orders).where(and(...whereConditions)).orderBy(desc(orders.createdAt)).limit(limit).offset(offset);

    // #3737: the count must use the same status/contactId filters as the rows.
    const [countResult] = await db.select({ count: count() }).from(orders).where(and(...whereConditions));
    const total = countResult?.count ?? 0;

    return NextResponse.json({ 
      orders: results, 
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    });
  } catch (error) {
    await logError({ error: error, context: 'orders/GET', requestMethod: 'GET' });
    return NextResponse.json({ error: 'Failed to fetch orders' }, { status: 500 });
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'orders', 'post');
    if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'orders.create');
    if (deny) return deny;

    const { tenantId, userId } = ctx;

    const rawBody = await readJsonBody(request);
    const validated = validateBody(createOrderSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const { contact_id: contactId, company_id: companyId, quote_id: quoteIdRaw, title, line_items: items, shipping_address: shippingAddress, tracking_number: _trackingNumber, notes, status, order_date: orderDate, expected_delivery_date: expectedDeliveryDate } = v;

    if (!items?.length) {
      return NextResponse.json({ error: 'At least one line item is required' }, { status: 400 });
    }

    // Workflow link (runtime audit G5): "Convert to Order" now records which quote
    // the order came from. The quote must be this tenant's and live.
    const quoteId = quoteIdRaw || null;
    if (quoteId) {
      const [q] = await db.select({ id: quotes.id }).from(quotes)
        .where(and(eq(quotes.id, quoteId), eq(quotes.tenantId, tenantId), isNull(quotes.deletedAt)))
        .limit(1);
      if (!q) return NextResponse.json(apiFail('QUOTE_NOT_FOUND', 'Quote not found'), { status: 400 });
    }

    // #3109: cost the order the way quotes and invoices do. A raw float
    // accumulation rounded once at the end could not be reconciled with the
    // per-line totals written below, and `|| 1` silently billed a schema-legal
    // quantity of 0 as one unit.
    const subtotal = sumLineItems(items);
    const totalAmount = subtotal;

    // Atomic per-tenant order-number generation (#2342): the previous COUNT(*)+1
    // read raced with concurrent inserts and collided with the unique
    // idx_orders_number. Mirrors the quote fix (#1611) and invoice fix (#1462):
    // lock the tenant row, derive MAX(sequence)+1, retry on unique violation.
    const MAX_RETRIES = 3;
    let order: typeof orders.$inferSelect | undefined;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        order = await db.transaction(async (tx) => {
          await tx.execute(sql`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`);
          const [maxRow] = await tx.select({
            maxNum: sql<number>`COALESCE(MAX(
              CASE WHEN ${orders.orderNumber} ~ '^ORD-[0-9]+$'
              THEN CAST(SUBSTRING(${orders.orderNumber} FROM 5) AS integer)
              ELSE 0 END
            ), 0)`
          }).from(orders).where(and(eq(orders.tenantId, tenantId), isNull(orders.deletedAt)));
          const seq = ((maxRow?.maxNum as number) ?? 0) + 1;
          const orderNumber = `ORD-${String(seq).padStart(5, '0')}`;

          const [o] = await tx.insert(orders).values({
            tenantId,
            contactId: contactId ?? null,
            companyId: companyId ?? null,
            quoteId,
            orderNumber,
            // #2876: the modal's Title / Order Date / Expected Delivery inputs used to be
            // dropped on the floor here — the page posted `title`/`orderDate` while the
            // schema wanted `line_items`/`contact_id`, so nothing reached this insert.
            title: title || `Order ${orderNumber}`,
            status: status ?? 'pending',
            orderDate: orderDate ?? new Date().toISOString().split('T')[0],
            expectedDeliveryDate: expectedDeliveryDate ?? null,
            subtotal: String(subtotal.toFixed(2)),
            discountAmount: '0',
            taxAmount: '0',
            shippingAmount: '0',
            totalAmount: String(totalAmount.toFixed(2)),
            shippingAddress: shippingAddress ?? null,
            shippingCity: null,
            shippingState: null,
            shippingCountry: null,
            shippingPostalCode: null,
            notes: notes ?? null,
            customerNotes: null,
            createdBy: userId,
          } as typeof orders.$inferInsert).returning();

          if (!o) throw new Error('Failed to create order');

          if (items?.length) {
            const lineItems = items.map((item, idx) => ({
              tenantId: ctx.tenantId,
              orderId: o.id,
              productId: null,
              serviceId: null,
              description: item.description,
              itemType: 'product',
              quantity: String(item.quantity ?? 1),
              unitPrice: String(item.unit_price ?? 0),
              total: lineTotal(item.quantity ?? 1, item.unit_price ?? 0).toFixed(2),
              sortOrder: idx,
            }));

            await tx.insert(orderLineItems).values(lineItems);
          }

          return o;
        });
        break;
      } catch (err: unknown) {
        const isUniqueViolation = err instanceof Error &&
          ((err as { code?: string }).code === '23505' || err.message.includes('unique'));
        if (isUniqueViolation && attempt < MAX_RETRIES - 1) continue;
        throw err;
      }
    }

    if (!order) {
      return NextResponse.json({ error: 'Failed to create order' }, { status: 500 });
    }

    return NextResponse.json({ order }, { status: 201 });
  } catch (error) {
    await logError({ error: error, context: 'orders/POST', requestMethod: 'POST' });
    return NextResponse.json({ error: 'Failed to create order' }, { status: 500 });
  }
});