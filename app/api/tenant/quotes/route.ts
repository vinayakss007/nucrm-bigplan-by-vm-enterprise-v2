/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { validateBody, readJsonBody, InvalidJsonBodyError } from '@/lib/api/validate';
import { createQuoteSchema } from '@/lib/api/schemas';
import { parsePageLimit } from '@/lib/api/query-params';
import { sumLineItems, sumLineTax, documentTotal, lineTotal, money } from '@/lib/money';
import { db } from '@/drizzle/db';
import { quotes, quoteLineItems, contacts, tenants } from '@/drizzle/schema';
import { workspaceCurrencyFromSettings } from '@/lib/currency';
import { eq, and, or, desc, sql, count, isNull, inArray } from 'drizzle-orm';
import { isUuid } from '@/lib/id';
import { requireAuth, requireModule, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { apiFail } from '@/lib/api/api-envelope';
import { clientDbErrorResponse } from '@/lib/api/db-client-error';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'quotes.view');
    if (deny) return deny;

    const modErr = await requireModule(ctx, 'sales-quotes');
    if (modErr) return modErr;

    const { tenantId } = ctx;

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const contactId = searchParams.get('contactId');
    const dealId = searchParams.get('dealId');
    const companyId = searchParams.get('company_id');
    if (companyId && !isUuid(companyId)) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid company_id'), { status: 400 });
    const { page, limit, offset } = parsePageLimit(searchParams);

    const conditions = [eq(quotes.tenantId, tenantId), isNull(quotes.deletedAt)];
    if (status) conditions.push(eq(quotes.status, status));
    if (contactId) conditions.push(eq(quotes.contactId, contactId));
    if (dealId) conditions.push(eq(quotes.dealId, dealId));
    // UX audit (company related records): the company's own quotes plus those
    // of its contacts, same tenant only.
    if (companyId) {
      conditions.push(or(
        eq(quotes.companyId, companyId),
        inArray(quotes.contactId, db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, tenantId), eq(contacts.companyId, companyId), isNull(contacts.deletedAt)))),
      )!);
    }
    const whereClause = and(...conditions);

    const fullRows = await db.select().from(quotes).where(whereClause).orderBy(desc(quotes.createdAt)).limit(limit).offset(offset);
    // #5061: full-row read; the tenant key never leaves the API.
    const results = fullRows.map((row) => {
      const { tenantId: _tenantId, ...safe } = row as typeof row & { tenantId?: string };
      return safe;
    });

    // The company view needs its own count; other callers keep the tenant-wide total.
    const totalRes = await db.select({ count: count() }).from(quotes).where(companyId ? whereClause : and(eq(quotes.tenantId, tenantId), isNull(quotes.deletedAt)));
    const total = totalRes[0]?.count ?? 0;

    return NextResponse.json({
      quotes: results,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    });
  } catch (error) {
    await logError({ error, context: 'tenant/quotes GET', requestMethod: 'GET' });
    return NextResponse.json({ error: 'Failed to fetch quotes' }, { status: 500 });
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'quotes', 'post');
    if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'quotes.manage');
    if (deny) return deny;

    const modErr = await requireModule(ctx, 'sales-quotes');
    if (modErr) return modErr;

    const { tenantId, userId } = ctx;

    const rawBody = await readJsonBody(request);
    const validated = validateBody(createQuoteSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    // #2876: this read `const tax = 0` and discarded the modal's Tax input
    // (page.tsx:340); `tax` is an amount — documentTotal is subtotal − discount + tax.
    const { contact_id: contactId, company_id: _companyId, deal_id: dealId, title, line_items: items, notes, terms, discount, status, issue_date: _issueDate, expiry_date: expiryDate, tax } = v;

    if (!title) {
      return NextResponse.json({ error: 'Title is required' }, { status: 400 });
    }

    const subtotal = items?.length ? sumLineItems(items) : 0;
    // An explicit document-level tax amount wins; otherwise derive it from the per-line tax rates the
    // client sent (previously ignored: an 18% line produced a total with no tax and a matching invoice).
    const taxAmount = money(tax) > 0 ? money(tax) : (items?.length ? sumLineTax(items) : 0);
    const totalAmount = documentTotal(subtotal, discount ?? 0, taxAmount);

    // #1611: Generate the quote number inside the transaction while holding a
    // row lock on the tenant, deriving it from MAX(sequence) (not COUNT(*)).
    // The old COUNT(*)+1 approach reused numbers after any delete, counted
    // soft-deleted rows, and was not concurrency-safe. Retry on the unique
    // constraint in case of a race despite the lock. Mirrors the invoice fix
    // (#1462) in app/api/tenant/invoices/route.ts.
    const MAX_RETRIES = 3;
    let quote: typeof quotes.$inferSelect | undefined;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        quote = await db.transaction(async (tx) => {
          // Serialize quote-number generation for this tenant.
          await tx.execute(sql`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`);

          const [maxRow] = await tx.select({
            maxNum: sql<number>`COALESCE(MAX(
              CASE WHEN ${quotes.quoteNumber} ~ '^QT-[0-9]+$'
              THEN CAST(SUBSTRING(${quotes.quoteNumber} FROM 4) AS integer)
              ELSE 0 END
            ), 0)`
          }).from(quotes).where(and(eq(quotes.tenantId, tenantId), isNull(quotes.deletedAt)));

          const seq = ((maxRow?.maxNum as number) ?? 0) + 1;
          const quoteNumber = `QT-${String(seq).padStart(5, '0')}`;

          // finder2 #9: quotes has no currency column, so the workspace currency
          // at creation time is recorded in metadata.currency and used by the
          // quote PDF and by convert-to-invoice.
          const [tenantRow] = await tx.select({ settings: tenants.settings })
            .from(tenants).where(eq(tenants.id, tenantId)); // primary key: one row

          const [q] = await tx.insert(quotes).values({
            tenantId,
            contactId: contactId || null,
            dealId: dealId || null,
            quoteNumber,
            title,
            status: status ?? 'draft',
            subtotal: subtotal.toFixed(2),
            discount: String(discount ?? 0),
            // an explicit document tax is stored as sent; a line-derived one is a computed amount
            tax: money(tax) > 0 ? String(tax) : taxAmount.toFixed(2),
            totalAmount: totalAmount.toFixed(2),
            expiresAt: expiryDate ? new Date(expiryDate) : null,
            notes,
            terms,
            metadata: { currency: workspaceCurrencyFromSettings(tenantRow?.settings) },
            createdBy: userId,
          }).returning();

          if (!q) throw new Error('Failed to create quote');

          if (items?.length) {
            const lineItems = items.map((item: { description?: string | null; quantity?: number; unit_price?: number; product_id?: string | null; service_id?: string | null; item_type?: string | null; tax_rate?: number }, idx: number) => ({
              tenantId,
              quoteId: q.id,
              productId: item.product_id ?? null,
              serviceId: item.service_id ?? null,
              itemType: item.item_type ?? (item.service_id ? 'service' : 'product'),
              description: item.description ?? '',
              quantity: String(item.quantity ?? 1),
              unitPrice: String(item.unit_price ?? 0),
              discountPercent: '0',
              // #3108: this read `item.tax_amount` — a key createQuoteSchema does
              // not declare (its line field is `tax_rate`) and schema.parse strips,
              // so every quote line persisted 0% tax for every client.
              taxPercent: String(item.tax_rate ?? 0),
              total: lineTotal(item.quantity ?? 1, item.unit_price ?? 0).toFixed(2),
              sortOrder: idx,
            } as typeof quoteLineItems.$inferInsert));
            await tx.insert(quoteLineItems).values(lineItems as typeof quoteLineItems.$inferInsert[]);
          }

          return q;
        });
        break; // success
      } catch (err: unknown) {
        const isUniqueViolation = err instanceof Error &&
          ((err as { code?: string }).code === '23505' || err.message.includes('unique'));
        if (isUniqueViolation && attempt < MAX_RETRIES - 1) continue;
        throw err;
      }
    }

    if (!quote) {
      return NextResponse.json({ error: 'Failed to create quote' }, { status: 500 });
    }

    const { tenantId: _tenantId, ...safeQuote } = quote as typeof quote & { tenantId?: string };
    return NextResponse.json({ quote: safeQuote }, { status: 201 });
  } catch (error) {
    // Postgres rejecting the caller's status is a bad request, not a server
    // fault; this literal 500 hid it from withApiRoute's classifier.
    if (error instanceof InvalidJsonBodyError) return NextResponse.json(apiFail('INVALID_JSON_BODY', 'Invalid JSON body'), { status: 400 });
    const clientErr = clientDbErrorResponse(error, 'POST');
    if (clientErr) return clientErr;
    await logError({ error, context: 'tenant/quotes POST', requestMethod: 'POST' });
    return NextResponse.json({ error: 'Failed to create quote' }, { status: 500 });
  }
});
