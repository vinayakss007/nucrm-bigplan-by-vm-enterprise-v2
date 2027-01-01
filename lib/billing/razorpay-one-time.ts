/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Razorpay plan purchases are one-time payments for one period (finder3 #8).
 *
 * `POST /api/tenant/billing/razorpay` creates a one-time Razorpay order, not a Razorpay
 * Subscription. Before this module the `payment.captured` webhook read tenant and plan from
 * the PAYMENT's notes and activated the plan with no end date. Razorpay Checkout was opened
 * without notes, so either the payment carried no tenant (paid, never activated) or it carried
 * the order's notes (one payment, the plan forever).
 *
 * Now:
 * - tenant, plan and interval come from the ORDER, fetched by `payment.order_id`, and the
 *   payment must match the order's amount and currency;
 * - the payment buys exactly one period: the paid-through date is now (or the end of the
 *   period already paid for the same plan) plus one month or one year;
 * - the date is recorded on the tenant's `subscriptions` row as `current_period_end` with
 *   `cancel_at_period_end = true`, which is what the existing `cron/subscription-check` expiry
 *   reads: an hour after the date it moves the tenant off the paid plan.
 *
 * Razorpay Subscriptions (plans, mandates, `subscription.charged`) would make this recurring;
 * that needs Razorpay plan ids per price and a mandate flow, so the one-time model is made
 * explicit instead, and the billing page says it is a one-month payment.
 */
import { plans, subscriptions, tenants } from '@/drizzle/schema';
import { and, asc, eq } from 'drizzle-orm';
import type { RlsTransaction } from '@/lib/db/rls';
import { applyTenantBillingPatch, billingWebhookTenant, type BillingPatchOutcome } from '@/lib/db/billing-webhook-context';
import { getOrder, getPlanAmount, normalizeRazorpayPlan, RazorpayApiError, type RazorpayOrder } from '@/lib/razorpay';
import { addMonthsClamped } from '@/lib/billing/recurrence-date';

export type RazorpayInterval = 'month' | 'year';

export interface RazorpayPaymentLike {
  id?: string;
  order_id?: string | null;
  amount?: number | null;
  currency?: string | null;
  notes?: { tenant_id?: string | null } | null;
}

export interface OneTimePurchase {
  tenantId: string;
  /** Canonical plan id (starter / pro / enterprise). */
  planId: string;
  interval: RazorpayInterval;
  orderId: string;
  paymentId: string | null;
}

export type PurchaseRefusal =
  | 'no_order'
  | 'order_not_found'
  | 'bad_tenant'
  | 'tenant_mismatch'
  | 'unknown_plan'
  | 'amount_mismatch';

export type PurchaseResolution =
  | { ok: true; purchase: OneTimePurchase }
  | { ok: false; reason: PurchaseRefusal; orderId: string | null };

/**
 * Read the purchase from the order the payment belongs to. A network or auth failure throws
 * (the webhook answers 500 and Razorpay retries); every other mismatch is a refusal the
 * webhook logs and acks, because retrying cannot change it.
 */
export async function resolveOneTimePurchase(
  payment: RazorpayPaymentLike,
  deps: { getOrder: (orderId: string) => Promise<RazorpayOrder> } = { getOrder },
): Promise<PurchaseResolution> {
  const orderId = typeof payment.order_id === 'string' && payment.order_id ? payment.order_id : null;
  if (!orderId) return { ok: false, reason: 'no_order', orderId };

  let order: RazorpayOrder;
  try {
    order = await deps.getOrder(orderId);
  } catch (err) {
    if (err instanceof RazorpayApiError && (err.statusCode === 404 || err.statusCode === 400)) {
      return { ok: false, reason: 'order_not_found', orderId };
    }
    throw err;
  }

  const notes = order.notes ?? {};
  const tenantId = billingWebhookTenant(notes['tenant_id']);
  if (!tenantId) return { ok: false, reason: 'bad_tenant', orderId };
  const paymentTenant = payment.notes?.tenant_id;
  if (paymentTenant && paymentTenant !== tenantId) return { ok: false, reason: 'tenant_mismatch', orderId };

  const interval = notes['interval'];
  const rawPlan = notes['plan_id'];
  if ((interval !== 'month' && interval !== 'year') || !rawPlan || getPlanAmount(rawPlan, interval) === null) {
    return { ok: false, reason: 'unknown_plan', orderId };
  }

  const sameCurrency = String(payment.currency ?? '').toUpperCase() === String(order.currency ?? '').toUpperCase();
  if (payment.amount !== order.amount || !sameCurrency) return { ok: false, reason: 'amount_mismatch', orderId };

  return {
    ok: true,
    purchase: {
      tenantId,
      planId: normalizeRazorpayPlan(rawPlan),
      interval,
      orderId,
      paymentId: payment.id ?? null,
    },
  };
}

/** One period after `from`: a calendar month (clamped to month end) or a year. */
export function periodEnd(from: Date, interval: RazorpayInterval): Date {
  return addMonthsClamped(from, interval === 'year' ? 12 : 1);
}

interface RowMetadata {
  provider?: string;
  plan_id?: string;
  razorpay_payment_id?: string;
}

/**
 * Where the new period starts: at the end of the period already paid through Razorpay for the
 * same plan (paying early extends it), otherwise now. A different plan starts now; the unused
 * part of the old one is not credited.
 */
export function periodStart(
  row: { metadata: unknown; currentPeriodEnd: Date | null } | undefined,
  planId: string,
  now: Date,
): Date {
  const meta = (row?.metadata ?? {}) as RowMetadata;
  const end = row?.currentPeriodEnd ? new Date(row.currentPeriodEnd) : null;
  if (meta.provider === 'razorpay' && meta.plan_id === planId && end && end.getTime() > now.getTime()) return end;
  return now;
}

export type ApplyOutcome =
  | { outcome: 'applied'; paidUntil: Date; patch: BillingPatchOutcome }
  | { outcome: 'duplicate' }
  | { outcome: 'unknown_tenant' };

/**
 * Activate the purchased plan until the end of the paid period. Runs inside the workspace
 * context the webhook opened; the tenant row lock serialises two captures for one tenant, so
 * two payments extend the period twice instead of racing to the same date.
 */
export async function applyOneTimePurchase(
  tx: RlsTransaction,
  purchase: OneTimePurchase,
  now: Date = new Date(),
): Promise<ApplyOutcome> {
  const { tenantId, planId } = purchase;
  const [tenant] = await tx
    .select({ id: tenants.id, status: tenants.status, deletedAt: tenants.deletedAt })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for('update');
  if (!tenant) return { outcome: 'unknown_tenant' };

  const [row] = await tx
    .select({
      id: subscriptions.id,
      metadata: subscriptions.metadata,
      currentPeriodEnd: subscriptions.currentPeriodEnd,
    })
    .from(subscriptions)
    .where(eq(subscriptions.tenantId, tenantId))
    .orderBy(asc(subscriptions.createdAt))
    .limit(1);

  // The delivery ledger already dedups an event id; this catches the same payment arriving
  // under a second event id, which would otherwise extend the period twice.
  if (purchase.paymentId && (row?.metadata as RowMetadata | null)?.razorpay_payment_id === purchase.paymentId) {
    return { outcome: 'duplicate' };
  }

  const start = periodStart(row, planId, now);
  const paidUntil = periodEnd(start, purchase.interval);

  // An operator's suspension, or a deleted workspace, keeps its status; the payment still
  // records the plan and period.
  const held = Boolean(tenant.deletedAt) || tenant.status === 'suspended';
  const patch = await applyTenantBillingPatch(tx, tenantId, {
    planId,
    ...(held ? {} : { status: 'active' }),
    billingType: 'razorpay',
    updatedAt: now,
  });

  // `subscriptions.plan_id` references `plans`; a catalog plan missing there must not undo
  // the activation, so the row then keeps no plan.
  const [plan] = await tx.select({ id: plans.id }).from(plans).where(eq(plans.id, planId)).limit(1);
  const values = {
    planId: plan ? planId : null,
    status: 'active',
    stripeSubscriptionId: null,
    stripeCustomerId: null,
    currentPeriodStart: now,
    currentPeriodEnd: paidUntil,
    // One-time: nothing renews it, so the expiry cron treats the end as final.
    cancelAtPeriodEnd: true,
    metadata: {
      provider: 'razorpay',
      one_time: true,
      plan_id: planId,
      interval: purchase.interval,
      razorpay_order_id: purchase.orderId,
      razorpay_payment_id: purchase.paymentId,
      paid_until: paidUntil.toISOString(),
    },
    updatedAt: now,
  };
  if (row) {
    await tx.update(subscriptions).set(values)
      .where(and(eq(subscriptions.id, row.id), eq(subscriptions.tenantId, tenantId)));
  } else {
    await tx.insert(subscriptions).values({ ...values, tenantId });
  }
  return { outcome: 'applied', paidUntil, patch };
}
