/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Invoice payment ledger.
 *
 * `invoice_payments` existed in the schema with no writer anywhere in the
 * codebase, while `invoices.amount_paid` / `invoices.balance_due` were listed
 * among the hand-editable fields on `PATCH /api/tenant/invoices/:id`. So the
 * only way to record that a customer had paid was to overwrite a summary number
 * by hand: no payment history, no partial-payment ledger, no record of who
 * entered it, and nothing to reconcile against.
 *
 * Every top-tier CRM treats payments as an append-only child ledger and DERIVES
 * the invoice summary from it. That is what this module does: the ledger is the
 * source of truth and `amount_paid` / `balance_due` / `status` / `paid_at` are
 * recomputed from it inside the same transaction as every mutation, so the
 * summary cannot drift from the payments that justify it.
 */

import { withTenantDb, type TenantDb } from '@/lib/db';
import type { RlsTransaction } from '@/lib/db/rls-client';
import { NO_USER_SENTINEL } from '@/lib/db/rls';
import { invoices, invoicePayments } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';

// #3405: the helper is shared — its own callers pass a branded client, while
// two external routes still pass a plain transaction handle they opened.
type DbTransaction = TenantDb | RlsTransaction;

/** Statuses that describe payment progress and may therefore be recomputed. */
const PAYMENT_DRIVEN_STATUSES = new Set(['draft', 'sent', 'partially_paid', 'paid', 'overdue']);

/**
 * The from-statuses the send route may claim `sent` from.
 *
 * `status` is this module's column: every value in `PAYMENT_DRIVEN_STATUSES` is
 * derived from the ledger by `recalculateInvoicePayments`, and the derivation
 * above reaches `sent` from money, never from a delivery. Issuing the document
 * is the one event still allowed to write it, and only while the row is a
 * `draft` — overwriting `paid` or `partially_paid` with `sent` makes the row
 * contradict its own summary, and overwriting `cancelled` or `void` resurrects
 * a document the recalculation deliberately refuses to touch (#3168).
 */
export const INVOICE_SENDABLE_FROM: readonly string[] = ['draft'];

export interface InvoiceTotals {
  totalAmount: number;
  amountPaid: number;
  balanceDue: number;
  status: string;
  paidAt: Date | null;
}

/** Money arrives from Postgres `decimal` as a string; normalise once. */
function money(value: unknown): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? '0'));
  return Number.isFinite(n) ? n : 0;
}

/** Round to cents so repeated float addition cannot drift. */
function toCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Recompute an invoice's payment summary FROM its ledger and persist it.
 *
 * Must be called inside the same transaction as the ledger mutation, otherwise
 * a concurrent write could leave the summary describing a different set of
 * payments than the one that exists.
 *
 * `status` is only ever moved between payment-driven values. A `cancelled` or
 * `void` invoice keeps its status: recording a refund against a cancelled
 * invoice should not quietly resurrect it as `sent`.
 */
/**
 * Serialize every payment-ledger change for one invoice (#payment-race).
 *
 * The overpayment check reads the invoice total and the ledger sum, then inserts. Without a row lock,
 * concurrent requests (double-click, client retry, two staff members) all read the same "outstanding"
 * amount, all pass, and all insert: three full payments of 1,100 landed on a 1,100 invoice, and each
 * transaction recalculated amount_paid from its own snapshot, so the invoice said 1,100 while the
 * ledger held 3,300. Locking the invoice row first makes check + insert + recalc atomic per invoice.
 * Re-entrant inside one transaction, so callers that already hold it are unaffected.
 */
async function lockInvoice(tx: DbTransaction, invoiceId: string, tenantId: string): Promise<void> {
  await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))
    .for('update');
}

export async function recalculateInvoicePayments(
  tx: DbTransaction,
  invoiceId: string,
  tenantId: string
): Promise<InvoiceTotals> {
  await lockInvoice(tx, invoiceId, tenantId);
  const [invoice] = await tx
    .select({ totalAmount: invoices.totalAmount, status: invoices.status, paidAt: invoices.paidAt })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))
    .limit(1);

  if (!invoice) throw new Error(`Invoice ${invoiceId} not found for tenant`);

  const [sum] = await tx
    .select({ total: sql<string>`COALESCE(SUM(${invoicePayments.amount}), 0)` })
    .from(invoicePayments)
    .where(
      and(
        eq(invoicePayments.invoiceId, invoiceId),
        eq(invoicePayments.tenantId, tenantId),
        sql`${invoicePayments.deletedAt} IS NULL`
      )
    );

  const totalAmount = toCents(money(invoice.totalAmount));
  const amountPaid = toCents(money(sum?.total));
  const balanceDue = toCents(totalAmount - amountPaid);

  const currentStatus = String(invoice.status);
  let status = currentStatus;
  if (PAYMENT_DRIVEN_STATUSES.has(currentStatus)) {
    if (amountPaid <= 0) {
      // Fall back to 'sent' rather than 'draft': an invoice that had payments
      // removed has certainly been issued.
      status = currentStatus === 'draft' ? 'draft' : 'sent';
    } else if (balanceDue > 0) {
      status = 'partially_paid';
    } else {
      status = 'paid';
    }
  }

  // paid_at marks WHEN the invoice was settled, so it is stamped on the unpaid→paid
  // transition and cleared if the balance reopens. It must not be re-stamped while
  // the invoice merely stays paid: #2226 made this recalculation the owner of the
  // column, and a bare `new Date()` here therefore moved the settlement date on
  // every later line edit, every webhook replay and every unrelated payment edit —
  // the date served to customers via /public/invoices and used for aging drifted
  // forward arbitrarily many times, under their feet.
  const staysPaid = status === 'paid' && currentStatus === 'paid' && invoice.paidAt != null;
  const paidAt = status === 'paid' ? (staysPaid ? invoice.paidAt : new Date()) : null;

  await tx
    .update(invoices)
    .set({
      amountPaid: amountPaid.toFixed(2),
      balanceDue: balanceDue.toFixed(2),
      status,
      paidAt,
      updatedAt: new Date(),
    })
    .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)));

  return { totalAmount, amountPaid, balanceDue, status, paidAt };
}

export interface RecordPaymentInput {
  invoiceId: string;
  tenantId: string;
  userId: string;
  amount: number;
  paymentDate: string;
  paymentMethod?: string | null;
  reference?: string | null;
  notes?: string | null;
  /** Permit a payment that takes the invoice past its total. */
  allowOverpayment?: boolean;
}

export interface RecordPaymentResult {
  payment: Record<string, unknown>;
  totals: InvoiceTotals;
}

export class PaymentError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'PaymentError';
  }
}

/**
 * Append a payment and recompute the invoice summary atomically.
 *
 * Overpayment is rejected by default. A payment larger than the outstanding
 * balance is far more often a typo than an intent, and silently accepting it
 * corrupts revenue reporting; `allowOverpayment` exists for the genuine cases
 * (currency rounding on international transfers, deliberate credit on account).
 */
export async function recordInvoicePayment(
  input: RecordPaymentInput
): Promise<RecordPaymentResult> {
  const amount = toCents(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new PaymentError('Payment amount must be greater than zero', 400);
  }

  return withTenantDb(input.tenantId, input.userId, async (tx) => {
    await lockInvoice(tx, input.invoiceId, input.tenantId);
    const [invoice] = await tx
      .select({
        id: invoices.id,
        status: invoices.status,
        totalAmount: invoices.totalAmount,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.id, input.invoiceId),
          eq(invoices.tenantId, input.tenantId),
          sql`${invoices.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!invoice) throw new PaymentError('Invoice not found', 404);
    if (invoice.status === 'cancelled' || invoice.status === 'void') {
      throw new PaymentError(`Cannot record a payment against a ${invoice.status} invoice`, 409);
    }

    if (!input.allowOverpayment) {
      const [sum] = await tx
        .select({ total: sql<string>`COALESCE(SUM(${invoicePayments.amount}), 0)` })
        .from(invoicePayments)
        .where(
          and(
            eq(invoicePayments.invoiceId, input.invoiceId),
            eq(invoicePayments.tenantId, input.tenantId),
            sql`${invoicePayments.deletedAt} IS NULL`
          )
        );
      const outstanding = toCents(money(invoice.totalAmount) - money(sum?.total));
      if (amount > outstanding) {
        throw new PaymentError(
          `Payment of ${amount.toFixed(2)} exceeds the outstanding balance of ${outstanding.toFixed(2)}. ` +
            'Pass allow_overpayment to record it anyway.',
          422
        );
      }
    }

    let payment: typeof invoicePayments.$inferSelect;
    try {
      const [inserted] = await tx
        .insert(invoicePayments)
        .values({
          tenantId: input.tenantId,
          invoiceId: input.invoiceId,
          amount: amount.toFixed(2),
          paymentDate: input.paymentDate,
          paymentMethod: input.paymentMethod ?? null,
          reference: input.reference ?? null,
          notes: input.notes ?? null,
          recordedBy: input.userId,
          createdBy: input.userId,
        })
        .returning();
      if (!inserted) throw new PaymentError('Failed to record payment', 500);
      payment = inserted;
    } catch (err: unknown) {
      // #1916: the pre-insert checks above race under double-submits, so the
      // partial unique index is the arbiter — surface a 409, not a 500.
      if (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505') {
        throw new PaymentError(
          `A payment with reference '${input.reference}' already exists for this workspace`,
          409,
        );
      }
      throw err;
    }

    const totals = await recalculateInvoicePayments(tx, input.invoiceId, input.tenantId);
    return { payment: payment as Record<string, unknown>, totals };
  });
}

export interface UpdatePaymentInput {
  invoiceId: string;
  paymentId: string;
  tenantId: string;
  userId: string;
  amount?: number;
  paymentDate?: string;
  paymentMethod?: string | null;
  reference?: string | null;
  notes?: string | null;
  /** Permit an edit that takes the invoice past its total. */
  allowOverpayment?: boolean;
}

/**
 * #2289: Correct a mis-keyed payment in place and recompute the invoice
 * summary atomically. Before this, void + re-record was the only fix path,
 * which loses the original row's identity and forces the reference (if any)
 * to be recycled. Same overpayment policy as recordInvoicePayment: raising an
 * amount past the outstanding balance is rejected unless allowOverpayment,
 * and the rejection rolls the whole transaction back so neither the ledger
 * row nor the summary keeps a partial edit.
 */
export async function updateInvoicePayment(input: UpdatePaymentInput): Promise<RecordPaymentResult> {
  let amount: number | undefined;
  if (input.amount !== undefined) {
    amount = toCents(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new PaymentError('Payment amount must be greater than zero', 400);
    }
  }

  return withTenantDb(input.tenantId, input.userId, async (tx) => {
    await lockInvoice(tx, input.invoiceId, input.tenantId);
    const [payment] = await tx
      .select()
      .from(invoicePayments)
      .where(
        and(
          eq(invoicePayments.id, input.paymentId),
          eq(invoicePayments.invoiceId, input.invoiceId),
          eq(invoicePayments.tenantId, input.tenantId),
          sql`${invoicePayments.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!payment) throw new PaymentError('Payment not found', 404);

    const patch: Partial<typeof invoicePayments.$inferInsert> = {
      updatedAt: new Date(),
      updatedBy: input.userId,
    };
    if (amount !== undefined) patch.amount = amount.toFixed(2);
    if (input.paymentDate !== undefined) patch.paymentDate = input.paymentDate;
    if (input.paymentMethod !== undefined) patch.paymentMethod = input.paymentMethod;
    if (input.reference !== undefined) patch.reference = input.reference;
    if (input.notes !== undefined) patch.notes = input.notes;

    let updated: typeof invoicePayments.$inferSelect | undefined;
    try {
      [updated] = await tx
        .update(invoicePayments)
        .set(patch)
        .where(
          and(
            eq(invoicePayments.id, input.paymentId),
            eq(invoicePayments.tenantId, input.tenantId)
          )
        )
        .returning();
    } catch (err: unknown) {
      // Same partial unique index (tenant, reference) as the insert path in
      // recordInvoicePayment — re-keying a reference can collide; answer 409,
      // not 500.
      if (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505') {
        throw new PaymentError(
          `A payment with reference '${input.reference}' already exists for this workspace`,
          409
        );
      }
      throw err;
    }

    if (!updated) throw new PaymentError('Payment not found', 404);

    const totals = await recalculateInvoicePayments(tx, input.invoiceId, input.tenantId);

    if (amount !== undefined && !input.allowOverpayment && totals.balanceDue < 0) {
      throw new PaymentError(
        `Edited payment takes the invoice ${Math.abs(totals.balanceDue).toFixed(2)} past its total. ` +
          'Pass allow_overpayment to record it anyway.',
        422
      );
    }

    return { payment: updated as Record<string, unknown>, totals };
  });
}

/**
 * Void a payment by soft-deleting it, then recompute the summary.
 *
 * Soft delete rather than hard: a payment that was recorded and reversed is
 * part of the financial history, and `audit_logs` alone cannot reconstruct the
 * amount and date. The ledger sum excludes soft-deleted rows.
 */
export async function voidInvoicePayment(opts: {
  invoiceId: string;
  paymentId: string;
  tenantId: string;
  userId: string;
}): Promise<InvoiceTotals> {
  return withTenantDb(opts.tenantId, opts.userId, async (tx) => {
    await lockInvoice(tx, opts.invoiceId, opts.tenantId);
    const [payment] = await tx
      .select({ id: invoicePayments.id })
      .from(invoicePayments)
      .where(
        and(
          eq(invoicePayments.id, opts.paymentId),
          eq(invoicePayments.invoiceId, opts.invoiceId),
          eq(invoicePayments.tenantId, opts.tenantId),
          sql`${invoicePayments.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!payment) throw new PaymentError('Payment not found', 404);

    await tx
      .update(invoicePayments)
      .set({ deletedAt: new Date(), deletedBy: opts.userId, updatedAt: new Date() })
      .where(
        and(
          eq(invoicePayments.id, opts.paymentId),
          eq(invoicePayments.tenantId, opts.tenantId)
        )
      );

    return recalculateInvoicePayments(tx, opts.invoiceId, opts.tenantId);
  });
}

/** List the live payments for an invoice, newest first. */
export async function listInvoicePayments(invoiceId: string, tenantId: string) {
  return withTenantDb(tenantId, NO_USER_SENTINEL, async (db) =>
    db
      .select()
      .from(invoicePayments)
      .where(
        and(
          eq(invoicePayments.invoiceId, invoiceId),
          eq(invoicePayments.tenantId, tenantId),
          sql`${invoicePayments.deletedAt} IS NULL`
        )
      )
      .orderBy(sql`${invoicePayments.paymentDate} DESC`));
}
