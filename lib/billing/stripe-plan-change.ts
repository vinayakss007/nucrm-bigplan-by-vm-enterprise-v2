/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * A plan change for a tenant that already pays through Stripe.
 *
 * `POST /api/tenant/billing/checkout` used to open a new `mode: 'subscription'` Checkout
 * Session on every "Upgrade to X" click, so a paying Starter tenant who upgraded was billed
 * for Starter AND Pro every month. Now, when the tenant's current subscription is still live
 * in Stripe, the route re-prices that subscription (one item, prorated) and opens no checkout.
 * Only a tenant without a live subscription goes through Checkout.
 */
import { getSubscription, updateSubscription, StripeError, type StripeSubscription } from '@/lib/stripe';
import { deriveUpgradeIdempotencyKey } from '@/lib/billing-idempotency';
import { planFromPriceId } from '@/lib/stripe-plan-resolution';

/** Stripe statuses whose subscription still exists and can be re-priced. */
const CHANGEABLE = new Set(['active', 'trialing', 'past_due', 'unpaid', 'paused']);
/** Statuses after which Stripe will never bill the subscription again. */
const ENDED = new Set(['canceled', 'incomplete_expired']);

export type LiveSubscription =
  | { kind: 'none' }
  | { kind: 'pending'; subscription: StripeSubscription }
  | { kind: 'live'; subscription: StripeSubscription };

/**
 * The tenant's current Stripe subscription, read from Stripe (the source of truth). `none`
 * when the tenant has none on record, Stripe no longer has it, or it has ended; `pending` while
 * its first payment is still open (`incomplete`), which must not get a second checkout either.
 */
export async function findLiveSubscription(
  stripeSubscriptionId: string | null | undefined,
  deps?: { getSubscription: typeof getSubscription },
): Promise<LiveSubscription> {
  // Nothing on record means Checkout, decided before the Stripe client is touched:
  // a `{ getSubscription }` default parameter read that binding even on this path.
  if (!stripeSubscriptionId) return { kind: 'none' };
  const readSubscription = deps?.getSubscription ?? getSubscription;
  let subscription: StripeSubscription;
  try {
    subscription = await readSubscription(stripeSubscriptionId);
  } catch (err) {
    // A subscription id Stripe does not know (deleted test data, another account) is no
    // subscription; anything else (network, auth) must not open a second one blind.
    if (err instanceof StripeError && err.statusCode === 404) return { kind: 'none' };
    throw err;
  }
  const status = String(subscription.status ?? '');
  if (ENDED.has(status)) return { kind: 'none' };
  if (CHANGEABLE.has(status)) return { kind: 'live', subscription };
  return { kind: 'pending', subscription };
}

export function currentPriceId(subscription: StripeSubscription): string | null {
  return subscription.items?.data?.[0]?.price?.id ?? null;
}

export interface PlanChangeInput {
  tenantId: string;
  userId: string;
  subscription: StripeSubscription;
  plan: string;
  interval: 'month' | 'year';
  priceId: string;
}

export type PlanChangeResult =
  | { ok: true; subscription: StripeSubscription; fromPlanId: string | null }
  | { ok: false; reason: 'same_price' };

/** Re-price the live subscription in place, prorated, with an intent-derived idempotency key. */
export async function changeSubscriptionPlan(
  input: PlanChangeInput,
  deps: { updateSubscription: typeof updateSubscription } = { updateSubscription },
): Promise<PlanChangeResult> {
  const fromPrice = currentPriceId(input.subscription);
  if (fromPrice === input.priceId) return { ok: false, reason: 'same_price' };
  const fromPlanId = planFromPriceId(fromPrice);

  const subscription = await deps.updateSubscription(input.subscription.id, {
    priceId: input.priceId,
    prorationBehavior: 'create_prorations',
    metadata: {
      tenant_id: input.tenantId,
      plan_id: input.plan,
      interval: input.interval,
      changed_by: input.userId,
    },
    // #2228: every retry of the same intent replays Stripe's first answer instead of
    // prorating twice.
    idempotencyKey: deriveUpgradeIdempotencyKey({
      tenantId: input.tenantId,
      stripeSubscriptionId: input.subscription.id,
      fromPlanId: fromPlanId ?? fromPrice,
      toPlanId: input.plan,
      interval: input.interval,
    }),
  });
  return { ok: true, subscription, fromPlanId };
}
