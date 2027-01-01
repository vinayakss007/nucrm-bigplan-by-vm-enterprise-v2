/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Tenant-side Offers list
 *   GET /api/tenant/offers?status=&contact_id=&deal_id=&page=&pageSize=
 *
 * Reads from `quotes` filtered to "submitted-for-buyer" rows
 * (i.e. those with `metadata.offer.public_token` set or status != 'draft').
 *
 * Returns just enough for the list page; detail goes through /api/tenant/quotes/[id].
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { quotes, contacts, tenants } from '@/drizzle/schema';
import { eq, and, desc, sql, count, isNull } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { withApiRoute } from '@/lib/api/with-api-route';
import { quoteCurrencyFromMetadata, workspaceCurrencyFromSettings } from '@/lib/currency';

const VALID_STATUSES = new Set(['draft', 'sent', 'viewed', 'accepted', 'declined', 'expired', 'cancelled']);

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'quotes.view');
    if (deny) return deny;

    const sp = req.nextUrl.searchParams;
    const status = sp.get('status');
    const contactId = sp.get('contact_id');
    const dealId = sp.get('deal_id');
    const page = Math.max(1, parseInt(sp.get('page') ?? '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(sp.get('pageSize') ?? '25', 10) || 25));
    const offset = (page - 1) * pageSize;

    const filters = [eq(quotes.tenantId, ctx.tenantId), isNull(quotes.deletedAt)];
    if (status && VALID_STATUSES.has(status)) filters.push(eq(quotes.status, status));
    if (contactId) filters.push(eq(quotes.contactId, contactId));
    if (dealId) filters.push(eq(quotes.dealId, dealId));

    const where = and(...filters);

    const [rows, totalRow, summary, tenantRow] = await Promise.all([
      db
        .select({
          id: quotes.id,
          quote_number: quotes.quoteNumber,
          title: quotes.title,
          status: quotes.status,
          total_amount: quotes.totalAmount,
          expires_at: quotes.expiresAt,
          sent_at: quotes.sentAt,
          accepted_at: quotes.acceptedAt,
          declined_at: quotes.declinedAt,
          contact_id: quotes.contactId,
          deal_id: quotes.dealId,
          created_at: quotes.createdAt,
          metadata: quotes.metadata,
          contact_name: sql<string>`COALESCE(${contacts.firstName} || ' ' || ${contacts.lastName}, '')`,
          contact_email: contacts.email,
        })
        .from(quotes)
        .leftJoin(contacts, eq(quotes.contactId, contacts.id))
        .where(where)
        .orderBy(desc(quotes.createdAt))
        .limit(pageSize)
        .offset(offset),
      db.select({ value: count() }).from(quotes).where(where),
      // Grouped by currency too, so amounts in different currencies are never added.
      db
        .select({
          status: quotes.status,
          currency: sql<string | null>`${quotes.metadata}->>'currency'`,
          n: sql<number>`count(*)::int`,
          amount: sql<number>`COALESCE(SUM(${quotes.totalAmount}), 0)::numeric`,
        })
        .from(quotes)
        .where(and(eq(quotes.tenantId, ctx.tenantId), isNull(quotes.deletedAt)))
        .groupBy(quotes.status, sql`${quotes.metadata}->>'currency'`),
      db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1),
    ]);
    // #5402: each offer renders in its own quote's currency. The summary
    // `amount` totals only the offers in the workspace currency; offers in any
    // other currency are counted in `other_currency_count`, not added.
    const workspaceCurrency = workspaceCurrencyFromSettings(tenantRow[0]?.settings);

    const total = Number(totalRow[0]?.value ?? 0);

    // Build lightweight offer-flavoured rows
    const offers = rows.map(r => {
      const meta = (r.metadata as { offer?: Record<string, unknown> } | null) ?? {};
      const offer = meta.offer ?? {};
      return {
        ...r,
        public_token: (offer as Record<string, unknown>)['public_token'] ?? null,
        sent_to_email: (offer as Record<string, unknown>)['sent_to_email'] ?? null,
        viewed_count: Number((offer as Record<string, unknown>)['viewed_count'] ?? 0),
        currency: quoteCurrencyFromMetadata(r.metadata, workspaceCurrency),
      };
    });

    return NextResponse.json({
      offers,
      currency: workspaceCurrency,
      pagination: { page, pageSize, total, pageCount: Math.max(1, Math.ceil(total / pageSize)) },
      summary: summary.reduce((acc, row) => {
        const entry = (acc[row.status] ??= { count: 0, amount: 0, other_currency_count: 0 });
        const n = Number(row.n);
        entry.count += n;
        // Same rule as each row's `currency`: a missing or invalid code is the workspace one.
        if (quoteCurrencyFromMetadata({ currency: row.currency }, workspaceCurrency) === workspaceCurrency) {
          entry.amount += Number(row.amount);
        } else {
          entry.other_currency_count += n;
        }
        return acc;
      }, {} as Record<string, { count: number; amount: number; other_currency_count: number }>),
    });
  } catch (err) {
    return apiError(err);
  }
});
