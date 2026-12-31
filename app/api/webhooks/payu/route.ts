/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { safeApiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { isPayUConfigured, verifyPayUResponse } from '@/lib/payu';
import { quotes, invoices, invoicePayments } from '@/drizzle/schema';
import { recalculateInvoicePayments } from '@/lib/billing/payments';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { allowedFromStatus } from '@/lib/offers';
import { NO_USER_SENTINEL, withTenantContext } from '@/lib/db/rls';
import { withQuoteWebhookLookupContext } from '@/lib/db/quote-webhook-context';
import { withTenantScope } from '@/lib/api/with-api-route';
import { logger } from '@/lib/logger';
import { apiFail } from '@/lib/api/api-envelope';
import { payuCallbackSchema } from '@/lib/api/schemas/zod-last';

/**
 * POST /api/webhooks/payu
 *
 * Handles PayU payment callback (success/failure).
 * PayU sends a POST with form data containing transaction details and hash.
 * This endpoint verifies the hash and records the payment outcome:
 *
 * - Success: appends an `invoice_payments` ledger entry for the invoice linked
 *   to the quoted order and recomputes the invoice summary (status -> 'paid',
 *   paid_at set on full settlement), then marks the quote accepted.
 * - Failure: records the failure on the quote's metadata.
 *
 * #3246 step 4c split the database work in two, because a callback has no workspace to
 * run under until its quote has been read. The lookup of the quote named in `txnid` runs
 * in one transaction carrying migration 0141's SELECT-only claim on that row and projects
 * {id, tenantId} and nothing else; the writes then run in a second transaction that names
 * the workspace that lookup returned. Before this, the single transaction opened with a
 * read FORCE RLS answered with zero rows, so every verified payment — success or failure —
 * replied `quote_not_found`, settled nothing, and returned the 200 that stops PayU retry.
 *
 * Writes are idempotent per txnid, so PayU retries / duplicate callbacks never
 * double-record a payment.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Quote statuses that must never be auto-flipped to 'accepted'. */
const QUOTE_TERMINAL_STATUSES = new Set(['accepted', 'declined', 'expired', 'cancelled']);

/**
 * True when err is a Postgres unique-violation (SQLSTATE 23505) — the
 * #1916 idempotency backstop firing. Drizzle surfaces the pg driver error
 * with `.code`, so duck-type instead of importing pg types here.
 */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';
}

interface ProcessResult {
  processed: boolean;
  alreadyProcessed?: boolean;
  reason?: string;
}

export async function POST(request: NextRequest) {
  // #3246: the workspace adopted below lives on the connection that set it and the pool
  // clears it on release, and nothing else wraps this anonymous path — pin one client.
  return withTenantScope(() => handlePayu(request));
}

async function handlePayu(request: NextRequest) {
  try {
    if (!isPayUConfigured()) {
      return NextResponse.json(apiFail('PAYU_IS_NOT_CONFIGURED', 'PayU is not configured'), { status: 503 });
    }

    const formData = await request.formData();

    const key = formData.get('key') as string | null;
    const txnid = formData.get('txnid') as string | null;
    const amount = formData.get('amount') as string | null;
    const productinfo = formData.get('productinfo') as string | null;
    const firstname = formData.get('firstname') as string | null;
    const email = formData.get('email') as string | null;
    const status = formData.get('status') as string | null;
    const hash = formData.get('hash') as string | null;
    const udf1 = (formData.get('udf1') as string) || '';
    const udf2 = (formData.get('udf2') as string) || '';
    const udf3 = (formData.get('udf3') as string) || '';
    const udf4 = (formData.get('udf4') as string) || '';
    const udf5 = (formData.get('udf5') as string) || '';
    const additionalCharges = (formData.get('additionalCharges') as string) || '';

    if (!key || !txnid || !amount || !productinfo || !firstname || !email || !status || !hash) {
      return NextResponse.json(apiFail('MISSING_REQUIRED_PAYMENT_PARAMETERS', 'Missing required payment parameters'), { status: 400 });
    }

    const isValid = verifyPayUResponse({
      key,
      txnid,
      amount,
      productinfo,
      firstname,
      email,
      status,
      hash,
      udf1,
      udf2,
      udf3,
      udf4,
      udf5,
      ...(additionalCharges ? { additionalCharges } : {}),
    });

    if (!isValid) {
      void logError({ error: 'PayU hash verification failed', context: 'webhooks/payu hash-verify', level: 'warning', metadata: { txnid } });
      return NextResponse.json(apiFail('HASH_VERIFICATION_FAILED', 'Hash verification failed'), { status: 400 });
    }

    // #5308: validate the verified fields; the hash check above ran on the
    // form values exactly as posted. A genuine callback that fails here would
    // fail the same way on every retry, so it is acknowledged (200), not retried.
    const parsed = payuCallbackSchema.safeParse(Object.fromEntries(formData.entries()));
    if (!parsed.success) {
      void logError({
        error: 'PayU callback failed validation',
        context: 'webhooks/payu payload',
        level: 'warning',
        metadata: { txnid: txnid.slice(0, 100), issues: parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`) },
      });
      return NextResponse.json({ received: true, processed: false, reason: 'invalid_payload' });
    }

    // Extract quoteId from txnid format: NUCRM_{quoteId}_{random}
    const txnParts = txnid.split('_');
    const quoteId = txnParts.length >= 3 ? txnParts.slice(1, -1).join('_') : txnid;

    if (!UUID_RE.test(quoteId)) {
      void logError({ error: 'PayU could not derive a valid quote id from txnid', context: 'webhooks/payu txnid-parse', level: 'warning', metadata: { txnid } });
      return NextResponse.json({
        received: true,
        txnid,
        status,
        quoteId,
        processed: false,
        reason: 'unrecognized_txnid_format',
      });
    }

    // The verified hash covers `txnid`, and the quote id inside it is the credential 0141
    // admits: one row by primary key, read-only (measured — the same UPDATE under the
    // claim alone touches 0 rows), and nothing at all once its transaction commits.
    const [owner] = await withQuoteWebhookLookupContext(quoteId, (tx) =>
      tx
        .select({ id: quotes.id, tenantId: quotes.tenantId })
        .from(quotes)
        .where(and(eq(quotes.id, quoteId), isNull(quotes.deletedAt)))
        .limit(1));

    if (!owner) {
      void logError({ error: 'PayU verified a txnid naming no quote row', context: 'webhooks/payu quote-lookup', level: 'warning', metadata: { txnid, quoteId } });
      return NextResponse.json({
        received: true,
        txnid,
        status,
        quoteId,
        processed: false,
        reason: 'quote_not_found',
      });
    }

    let result: ProcessResult;
    try {
      result = await withTenantContext(owner.tenantId, NO_USER_SENTINEL, async (tx): Promise<ProcessResult> => {
        const now = new Date();

        // Re-read under the adopted workspace: the claim that found the row is closed with
        // its own transaction, and the columns the writes branch on belong to this snapshot.
        const [quote] = await tx
          .select({
            id: quotes.id,
            tenantId: quotes.tenantId,
            status: quotes.status,
            metadata: quotes.metadata,
          })
          .from(quotes)
          .where(and(eq(quotes.id, owner.id), isNull(quotes.deletedAt)))
          .limit(1);

        if (!quote) {
          return { processed: false, reason: 'quote_not_found' };
        }

        // Latest live invoice raised from this quote. Row is locked FOR UPDATE
        // so two concurrent callbacks for the same invoice serialize here.
        const [invoice] = await tx
          .select({
            id: invoices.id,
            status: invoices.status,
            totalAmount: invoices.totalAmount,
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, quote.tenantId),
              eq(invoices.quoteId, quote.id),
              isNull(invoices.deletedAt)
            )
          )
          .orderBy(desc(invoices.createdAt))
          .limit(1)
          .for('update');

        if (status === 'success') {
          const paidAmount = parseFloat(amount);
          if (!Number.isFinite(paidAmount) || paidAmount <= 0) {
            void logError({ error: `PayU invalid amount '${amount}'`, context: 'webhooks/payu invalid-amount', level: 'warning', metadata: { txnid, amount } });
            return { processed: false, reason: 'invalid_amount' };
          }

          if (invoice) {
            if (invoice.status === 'cancelled' || invoice.status === 'void') {
              void logError({ error: `PayU refusing to record payment against ${invoice.status} invoice`, context: 'webhooks/payu invoice-not-payable', level: 'warning', metadata: { txnid, invoiceId: invoice.id, invoiceStatus: invoice.status } });
              return { processed: false, reason: `invoice_${invoice.status}` };
            }

            // Idempotency: skip if this txnid already recorded a payment, or
            // the invoice was already settled outside this callback.
            const [existing] = await tx
              .select({ id: invoicePayments.id })
              .from(invoicePayments)
              .where(
                and(
                  eq(invoicePayments.reference, txnid),
                  eq(invoicePayments.tenantId, quote.tenantId),
                  isNull(invoicePayments.deletedAt)
                )
              )
              .limit(1);

            if (existing || invoice.status === 'paid') {
              return { processed: false, alreadyProcessed: true };
            }

            // #1917: the PayU hash proves the post body wasn't tampered with,
            // NOT that `amount` matches what is owed. Guard against posting
            // more than the outstanding balance — same default recordInvoicePayment
            // applies. Partial payments remain allowed (ledger derives 'paid').
            const totalsBefore = await recalculateInvoicePayments(tx, invoice.id, quote.tenantId);
            if (paidAmount > totalsBefore.balanceDue + 0.01) {
              void logError({
                error: `PayU overpayment rejected: posted ${paidAmount}, outstanding ${totalsBefore.balanceDue}`,
                context: 'webhooks/payu overpayment',
                level: 'warning',
                metadata: { txnid, invoiceId: invoice.id, paidAmount, balanceDue: totalsBefore.balanceDue },
              });
              return { processed: false, reason: 'overpayment_rejected' };
            }

            // Append-only ledger entry; the invoice summary below is derived
            // from it (amount_paid / balance_due / status / paid_at).
            // #1916: the SELECT above races under concurrent callbacks, so the
            // partial unique index uq_invoice_payments_tenant_reference is the
            // real arbiter — a 23505 loser is a duplicate, not an error.
            try {
              await tx.insert(invoicePayments).values({
                tenantId: quote.tenantId,
                invoiceId: invoice.id,
                amount: paidAmount.toFixed(2),
                paymentDate: now.toISOString().slice(0, 10),
                paymentMethod: 'payu',
                reference: txnid,
                notes: `PayU online payment (${email})`,
              });
            } catch (err) {
              if (isUniqueViolation(err)) {
                return { processed: false, alreadyProcessed: true };
              }
              throw err;
            }

            // Recomputes status ('paid' + paid_at when fully settled) inside
            // this same transaction so the summary cannot drift from the ledger.
            await recalculateInvoicePayments(tx, invoice.id, quote.tenantId);
          }

          // A paid quote is an accepted quote — unless it already reached a
          // terminal state (declined/expired/cancelled), which we never override.
          // #3407: the read above is not a lock, so the from-set rides in the
          // WHERE too. A decline that commits in the gap between the read and
          // this write now matches zero rows instead of being overwritten by a
          // payment callback that started before it.
          if (!QUOTE_TERMINAL_STATUSES.has(quote.status)) {
            await tx
              .update(quotes)
              .set({ status: 'accepted', acceptedAt: now, updatedAt: now })
              .where(and(
                eq(quotes.id, quote.id),
                eq(quotes.tenantId, quote.tenantId),
                inArray(quotes.status, allowedFromStatus('accepted')),
              ));
          }

          return { processed: true };
        }

        // ── Failure path ────────────────────────────────────────────────
        // No invoice mutation: a failed attempt leaves the invoice sent/
        // overdue as-is. Record the failure on the quote's metadata.
        const meta =
          quote.metadata && typeof quote.metadata === 'object'
            ? (quote.metadata as Record<string, unknown>)
            : {};
        const payuMeta =
          meta.payu && typeof meta.payu === 'object'
            ? (meta.payu as Record<string, unknown>)
            : {};
        const failures = Array.isArray(payuMeta.failures) ? payuMeta.failures : [];

        const alreadyRecorded = failures.some(
          (f) =>
            typeof f === 'object' &&
            f !== null &&
            (f as Record<string, unknown>).txnid === txnid
        );
        if (alreadyRecorded) {
          return { processed: false, alreadyProcessed: true };
        }

        await tx
          .update(quotes)
          .set({
            metadata: {
              ...meta,
              payu: {
                ...payuMeta,
                lastStatus: 'failed',
                lastFailedTxnId: txnid,
                lastFailedAt: now.toISOString(),
                failures: [...failures, { txnid, amount, at: now.toISOString() }].slice(-10),
              },
            },
            updatedAt: now,
          })
          .where(and(eq(quotes.id, quote.id), eq(quotes.tenantId, quote.tenantId)));

        return { processed: true };
      });
    } catch (dbErr: unknown) {
      void logError({ error: dbErr, context: 'webhooks/payu DB update', metadata: { txnid } });
      // Non-2xx makes PayU retry the callback later.
      throw dbErr;
    }

    logger.info(`[PayU Webhook] Payment ${status} for quote: ${quoteId}, txnid: ${txnid}`); // #4511: raw result object dropped from log (may carry hash fields)

    // Return success to PayU (acknowledge receipt)
    return NextResponse.json({
      received: true,
      txnid,
      status,
      quoteId,
      ...result,
    });
  } catch (err: unknown) {
    void logError({ error: err, context: 'webhooks/payu callback' });
    // #2527: this is a public payment callback, and a DB failure here arrives as
    // `Failed query: <full SQL> params: <every bound value>` — customer email/phone,
    // invoice ids, tenant UUIDs. `apiError` scrubs driver text in every environment
    // (#2285); echoing `err.message` straight into the body bypassed that.
    return safeApiError(err);
  }
}
