/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The tenant's one `subscriptions` row, written from Stripe webhooks.
 *
 * Before this module nothing inserted into `subscriptions` (the webhook only UPDATEd rows that
 * never existed), so `/api/tenant/billing/subscription/{upgrade,downgrade,cancel,resume}` all
 * answered 404 "No active subscription found" and the double-charging checkout was the only
 * way to change plan.
 *
 * The row is one per tenant and always describes the tenant's CURRENT plan subscription. The
 * routes above read it with `findFirst({ where: tenantId })`, so keeping a single row is what
 * makes that read unambiguous. The table has no unique index on `stripe_subscription_id` or
 * `tenant_id` (and this change adds no migration), so two webhook deliveries are serialised on
 * the tenant row lock before the read-then-insert.
 *
 * - `makeCurrent` (checkout.session.completed) points the row at the given subscription.
 * - Without it, an event for a subscription that is not the row's subscription is reported as
 *   `other_subscription` and nothing is written: an old, superseded subscription must not
 *   rewrite the tenant's billing record.
 * - Each write stores the Stripe `event.created` it applied in `metadata.stripe_event_created`,
 *   and an older event for the same subscription is `stale` (Stripe does not deliver in order).
 */
import { plans, subscriptions, tenants } from '@/drizzle/schema';
import { and, asc, eq } from 'drizzle-orm';
import type { RlsTransaction } from '@/lib/db/rls';
import type { StripeSubscription } from '@/lib/stripe';
import { getSubscriptionPeriodEnd, getSubscriptionPeriodStart } from '@/lib/stripe-period';

export interface RecordableStripeSubscription {
  id?: string | null;
  customer?: string | { id?: string } | null;
  cancel_at_period_end?: boolean;
  current_period_start?: number | null;
  current_period_end?: number | null;
  items?: { data?: Array<unknown> | null } | null;
}

export interface RecordSubscriptionInput {
  subscription: RecordableStripeSubscription;
  /** Plan resolved from the price; `null` (unmapped price) leaves the row's plan alone. */
  planId: string | null;
  /** Tenant-vocabulary status (`cancelled` is stored as the row's `canceled`). */
  status: string;
  /** Stripe `event.created` (unix seconds); undefined when the payload has none. */
  eventCreated?: number;
  /** Point the row at this subscription even if it described another one. */
  makeCurrent?: boolean;
}

export type RecordSubscriptionOutcome = 'inserted' | 'updated' | 'stale' | 'other_subscription' | 'skipped';

/** The outcomes after which the tenant row may follow the event. */
export function subscriptionEventApplies(outcome: RecordSubscriptionOutcome): boolean {
  return outcome === 'inserted' || outcome === 'updated';
}

function customerIdOf(customer: RecordableStripeSubscription['customer']): string | null {
  if (typeof customer === 'string') return customer;
  return customer?.id ?? null;
}

function lastEventCreated(metadata: unknown): number | null {
  const value = (metadata as Record<string, unknown> | null | undefined)?.['stripe_event_created'];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

async function planExists(tx: RlsTransaction, planId: string): Promise<boolean> {
  const [plan] = await tx.select({ id: plans.id }).from(plans).where(eq(plans.id, planId)).limit(1);
  return Boolean(plan);
}

export async function recordStripeSubscription(
  tx: RlsTransaction,
  tenantId: string,
  input: RecordSubscriptionInput,
): Promise<RecordSubscriptionOutcome> {
  const { subscription, planId, eventCreated, makeCurrent } = input;
  const stripeSubscriptionId = subscription.id;
  if (!stripeSubscriptionId) return 'skipped';

  // Serialise every writer of this tenant's billing row (see the module comment).
  await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('update');

  const [row] = await tx
    .select({
      id: subscriptions.id,
      stripeSubscriptionId: subscriptions.stripeSubscriptionId,
      metadata: subscriptions.metadata,
    })
    .from(subscriptions)
    .where(eq(subscriptions.tenantId, tenantId))
    .orderBy(asc(subscriptions.createdAt))
    .limit(1);

  const sameSubscription = row?.stripeSubscriptionId === stripeSubscriptionId;
  if (row && row.stripeSubscriptionId && !sameSubscription && !makeCurrent) return 'other_subscription';

  const previous = sameSubscription ? lastEventCreated(row?.metadata) : null;
  if (typeof eventCreated === 'number' && previous !== null && eventCreated < previous) return 'stale';

  const values: Partial<typeof subscriptions.$inferInsert> = {
    stripeSubscriptionId,
    status: input.status === 'cancelled' ? 'canceled' : input.status,
    updatedAt: new Date(),
  };
  // `subscriptions.plan_id` references `plans`; a catalog plan missing from that table must not
  // fail the whole event (and with it the tenant's activation), so the row then keeps no plan.
  if (planId && await planExists(tx, planId)) values.planId = planId;
  const customerId = customerIdOf(subscription.customer);
  if (customerId) values.stripeCustomerId = customerId;
  if (typeof subscription.cancel_at_period_end === 'boolean') values.cancelAtPeriodEnd = subscription.cancel_at_period_end;
  // #1915: API 2025+ moved the period fields onto the items; 0 means the payload has neither.
  const periodStart = getSubscriptionPeriodStart(subscription as StripeSubscription);
  const periodEnd = getSubscriptionPeriodEnd(subscription as StripeSubscription);
  if (periodStart) values.currentPeriodStart = new Date(periodStart * 1000);
  if (periodEnd) values.currentPeriodEnd = new Date(periodEnd * 1000);

  // A row moved to a new subscription starts a new event history.
  const baseMetadata = sameSubscription ? ((row?.metadata as Record<string, unknown> | null) ?? {}) : {};
  values.metadata = typeof eventCreated === 'number'
    ? { ...baseMetadata, stripe_event_created: Math.max(eventCreated, previous ?? eventCreated) }
    : baseMetadata;

  if (row) {
    if (!sameSubscription) {
      // The row now describes another subscription: drop the old one's period and flags.
      values.currentPeriodStart ??= null;
      values.currentPeriodEnd ??= null;
      values.cancelAtPeriodEnd ??= false;
    }
    await tx.update(subscriptions).set(values)
      .where(and(eq(subscriptions.id, row.id), eq(subscriptions.tenantId, tenantId)));
    return 'updated';
  }

  await tx.insert(subscriptions).values({ ...values, tenantId });
  return 'inserted';
}
