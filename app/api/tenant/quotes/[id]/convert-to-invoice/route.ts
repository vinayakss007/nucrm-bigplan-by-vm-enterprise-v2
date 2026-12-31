/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Convert a quote to an invoice
 * POST /api/tenant/quotes/[id]/convert-to-invoice
 * body: { due_date? }
 *
 * Creates a new invoice from the quote's line items and links them.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiFail } from '@/lib/api/api-envelope';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { quotes, quoteLineItems, invoices, invoiceLineItems, activities, tenants } from '@/drizzle/schema';
import { quoteCurrencyFromMetadata, workspaceCurrencyFromSettings } from '@/lib/currency';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { logAudit } from '@/lib/audit';
import { ConcurrencyError } from '@/lib/concurrency';
import { canTransition } from '@/lib/offers';
import { transitionStatus } from '@/lib/state/transition';
import { allowedFromStatus as transitionFrom } from '@/lib/state/transitions';
import { money, round2 } from '@/lib/money';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { convertQuoteToInvoiceSchema } from '@/lib/api/schemas/api-c-1';
import { withApiRoute } from '@/lib/api/with-api-route';

/**
 * #2228: a 23505 raised by the partial unique index uq_invoices_quote_id
 * means someone else converted this quote first — it is NOT the generic
 * invoice-number collision the retry loop exists for. Checks the constraint
 * name on the error and its cause (node-postgres errors surface the raw
 * driver object via `cause` under some drizzle versions).
 */
function isQuoteUniqueViolation(err: unknown): boolean {
  const candidates = [err, (err as { cause?: unknown })?.cause];
  return candidates.some((c) => {
    if (!c) return false;
    const e = c as { code?: string; constraint?: string; message?: string };
    const codeOk = e.code === '23505' || String(e.message ?? '').includes('23505');
    const constraintOk = e.constraint === 'uq_invoices_quote_id'
      || String(e.message ?? '').includes('uq_invoices_quote_id');
    return codeOk && constraintOk;
  });
}

export const POST = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'quotes', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'invoices.create');
    if (deny) return deny;

    const { id } = await params;
    if (!id) return NextResponse.json({ error: 'Quote ID required' }, { status: 400 });

    const quote = await db.query.quotes.findFirst({
      where: and(eq(quotes.id, id), eq(quotes.tenantId, ctx.tenantId), isNull(quotes.deletedAt)),
    });
    if (!quote) return NextResponse.json({ error: 'Quote not found' }, { status: 404 });

    // #3407: conversion is the seller's accept-and-invoice path, but it used to
    // accept *any* quote — a declined, expired, cancelled or still-draft quote
    // was resurrected as 'accepted' by converting it, and the status write was
    // keyed on the id alone. The registry's accepted from-set (sent/viewed) plus
    // the already-accepted idempotent case is the only set this route converts.
    const alreadyAccepted = quote.status === 'accepted';
    if (!alreadyAccepted && !canTransition(quote.status, 'accepted')) {
      return NextResponse.json(
        { error: `Quote cannot be converted from '${quote.status}'.` },
        { status: 409 },
      );
    }

    // Check if already converted
    const existing = await db.query.invoices.findFirst({
      where: and(eq(invoices.quoteId, id), isNull(invoices.deletedAt)),
    });
    if (existing) {
      return NextResponse.json(apiFail('ALREADY_CONVERTED', 'Quote already converted to invoice', { invoiceId: existing.id }), { status: 409 });
    }

    // The body is optional (the quote page posts none), so an unreadable one
    // still means "no options"; a readable one must match the schema.
    let rawBody: unknown = {};
    try {
      rawBody = await readJsonBody(req);
    } catch (err) {
      void logError({ error: err, context: 'quotes/[id]/convert-to-invoice POST body parse' });
    }
    const validated = validateBody(convertQuoteToInvoiceSchema, rawBody ?? {});
    if (validated instanceof NextResponse) return validated;
    const body = validated.data;

    const dueDate = body.due_date ? body.due_date : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    // Copy line items before transaction (read-only)
    const items = await db.select().from(quoteLineItems).where(eq(quoteLineItems.quoteId, id));

    // Generate invoice number (race-condition safe: derive MAX inside the
    // transaction while holding a row lock on the tenant)
    const MAX_RETRIES = 3;
    let invoice: Awaited<ReturnType<typeof db.query.invoices.findFirst>> | undefined;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        // Create invoice + line items + activity in a single transaction
        invoice = await db.transaction(async (tx) => {
          // Lock the tenant row to serialize invoice number generation
          await tx.execute(
            sql`SELECT id FROM tenants WHERE id = ${ctx.tenantId} FOR UPDATE`
          );

          const [maxRow] = await tx.select({
            maxNum: sql<number>`COALESCE(MAX(
              CASE WHEN ${invoices.invoiceNumber} ~ '^INV-[0-9]+$'
              THEN CAST(SUBSTRING(${invoices.invoiceNumber} FROM 5) AS integer)
              ELSE 0 END
            ), 0)`
          }).from(invoices).where(eq(invoices.tenantId, ctx.tenantId));

          const seq = ((maxRow?.maxNum as number) ?? 0) + 1;
          const invoiceNumber = `INV-${String(seq).padStart(5, '0')}`;

          // finder2 #9: the invoice keeps the quote's currency (metadata.currency),
          // or the workspace currency for a quote created before it was recorded.
          const [tenantRow] = await tx.select({ settings: tenants.settings })
            .from(tenants).where(eq(tenants.id, ctx.tenantId)); // primary key: one row

          const invoiceValues = {
            tenantId: ctx.tenantId,
            createdBy: ctx.userId,
            contactId: quote.contactId ?? undefined,
            // #1818: carry the company and deal from the quote onto the invoice.
            // These were previously dropped (companyId hard-coded to undefined,
            // dealId never set), which broke B2B revenue attribution even though
            // both invoices.companyId and invoices.dealId columns exist for it.
            companyId: quote.companyId ?? undefined,
            dealId: quote.dealId ?? undefined,
            invoiceNumber,
            currency: quoteCurrencyFromMetadata(quote.metadata, workspaceCurrencyFromSettings(tenantRow?.settings)),
            title: quote.title,
            status: 'draft',
            issueDate: new Date().toISOString().slice(0, 10),
            dueDate,
            subtotal: quote.subtotal ?? '0',
            discountType: 'fixed',
            discountValue: quote.discount ?? '0',
            discountAmount: quote.discount ?? '0',
            taxRate: '0',
            taxAmount: quote.tax ?? '0',
            totalAmount: quote.totalAmount ?? '0',
            amountPaid: '0',
            balanceDue: quote.totalAmount ?? '0',
            quoteId: id,
            notes: quote.notes ?? undefined,
            terms: quote.terms ?? undefined,
          };
          const [inv] = await tx.insert(invoices).values([invoiceValues]).returning();

          if (!inv) {
            throw new Error('Failed to create invoice');
          }

          // Copy line items
          if (items.length > 0) {
            await tx.insert(invoiceLineItems).values(
              items.map((item, idx) => ({
                tenantId: ctx.tenantId,
                invoiceId: inv.id,
                productId: item.productId ?? undefined,
                serviceId: item.serviceId ?? undefined,
                description: item.description ?? '',
                itemType: item.itemType ?? (item.serviceId ? 'service' : 'product'),
                quantity: item.quantity ?? '1',
                unitPrice: item.unitPrice ?? '0',
                discountType: 'percentage' as const,
                discountValue: item.discountPercent ?? '0',
                discountAmount: '0',
                taxRate: item.taxPercent ?? '0',
                // #3108: was hard-coded '0'. Quote lines now persist real
                // per-line tax (the quote route used to read a stripped
                // `tax_amount` key); derive the line tax amount the same way
                // invoices/route.ts L-1 does, so line sums reconcile with the
                // header after conversion.
                taxAmount: round2(money(item.total ?? '0') * money(item.taxPercent ?? '0') / 100).toFixed(2),
                total: item.total ?? '0',
                sortOrder: idx,
              }))
            );
          }

          // #2222: the activity row is logged AFTER commit (below), not here.
          // A try/catch inside the tx is a trap: the failed insert aborts the
          // Postgres transaction, so the next statement (`tx.update(quotes)`)
          // dies with 25P02 and the whole conversion 500s anyway — the
          // "non-fatal" warning just hides which statement actually broke.

          // #3407: claim the accepted from-set in the WHERE, not just in the
          // check above. A decline/expiry that commits between the read and this
          // write would otherwise be overwritten by the conversion's own accept;
          // the claim turns that into a rollback of the invoice insert (409)
          // instead of a resurrection. `accepted` stays in the set so the
          // already-accepted idempotent path still writes nothing away, and
          // COALESCE keeps the original acceptance timestamp.
          // #3407 PR-4A: the claim belongs to the shared helper and the quotes
          // registry. 'accepted' is kept in the from-set for the idempotent
          // re-convert path, and COALESCE keeps the original acceptance stamp.
          const claimed = await transitionStatus(tx, {
            table: quotes,
            id,
            tenantId: ctx.tenantId,
            from: [...transitionFrom('quotes', 'accepted'), 'accepted'],
            to: 'accepted',
            patch: {
              acceptedAt: sql`COALESCE(${quotes.acceptedAt}, ${new Date()})`,
              updatedAt: new Date(),
              updatedBy: ctx.userId,
            },
          });

          if (!claimed.ok) throw new ConcurrencyError('Quote');

          return inv;
        });
        break; // success
      } catch (err: unknown) {
        // #2228 / #2257: the partial unique index uq_invoices_quote_id
        // (migration 0108) is now the arbiter for concurrent converts of the
        // same quote — the pre-check above only short-circuits the common
        // case and cannot win races. The loser of the race lands here with
        // 23505 on THAT constraint (not the invoice-number unique, which the
        // FOR UPDATE lock + retry loop handle): do NOT retry (every retry
        // violates again) and do NOT surface a 500 — answer the same 409 +
        // winner invoice id the pre-check would have given.
        if (isQuoteUniqueViolation(err)) {
          const raced = await db.query.invoices.findFirst({
            where: and(eq(invoices.quoteId, id), isNull(invoices.deletedAt)),
          });
          if (raced) {
            return NextResponse.json(apiFail('ALREADY_CONVERTED', 'Quote already converted to invoice', { invoiceId: raced.id }), { status: 409 });
          }
          // Index violated but no live row visible (e.g. winner was
          // soft-deleted concurrently): still cleaner than a 500.
          return NextResponse.json(apiFail('ALREADY_CONVERTED', 'Quote already converted to invoice'), { status: 409 });
        }
        const isUniqueViolation = err instanceof Error && ((err as { code?: string }).code === '23505' || err.message.includes('unique'));
        if (isUniqueViolation && attempt < MAX_RETRIES - 1) continue;
        throw err;
      }
    }

    if (!invoice) {
      return NextResponse.json({ error: 'Failed to create invoice' }, { status: 500 });
    }

    // #2222: non-critical activity row written AFTER commit on the regular
    // pool — its failure can no longer abort (or silently poison) the
    // conversion transaction.
    await db.insert(activities).values({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      entityType: 'quote',
      entityId: id,
      contactId: quote.contactId,
      dealId: quote.dealId ?? null,
      eventType: 'quote_converted',
      description: `Quote "${quote.title}" converted to invoice ${invoice.invoiceNumber ?? ''}`,
      metadata: { quote_id: id, invoice_id: invoice.id, invoice_number: invoice.invoiceNumber ?? null },
    }).catch(err => void logError({ error: err, context: 'convert-to-invoice activity', tenantId: ctx.tenantId, level: 'warning' }));

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'quote_converted_to_invoice',
      entityType: 'quote',
      entityId: id,
      newData: { invoice_id: invoice.id, invoice_number: (invoice as { invoiceNumber?: string }).invoiceNumber },
    });

    return NextResponse.json({
      ok: true,
      invoiceId: invoice.id,
      invoiceNumber: (invoice as { invoiceNumber?: string }).invoiceNumber,
      totalAmount: invoice.totalAmount,
    });
  } catch (err) {
    await logError({ error: err, context: 'tenant/quotes/[id]/convert-to-invoice POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
