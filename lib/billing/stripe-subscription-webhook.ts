/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * `customer.subscription.{created,updated,deleted}` for `POST /api/webhooks/stripe`.
 *
 * A tenant has one plan subscription: the one `tenants.stripe_subscription_id` names. Before
 * this module the updated/deleted handlers resolved the tenant by metadata or customer and
 * applied ANY subscription's event to it. A tenant who paid for a second subscription (the old
 * checkout opened one per upgrade) had its plan set back at each renewal of the old one, and
 * cancelling the old one in the Stripe portal downgraded the paying tenant to `free`.
 *
 * Now an event changes the tenant only when its subscription is the tenant's current one (or
 * the tenant has none on record), the tenant's `subscriptions` row accepted it (not stale, not
 * another subscription; see lib/billing/stripe-subscription-record.ts), and an operator has not
 * suspended the workspace (lib/billing/tenant-status-guard.ts).
 */
import {
  applyTenantBillingPatch,
  withBillingWebhookContext,
  type BillingWebhookReporter,
} from '@/lib/db/billing-webhook-context';
import { recordStripeSubscription, subscriptionEventApplies, type RecordableStripeSubscription } from '@/lib/billing/stripe-subscription-record';
import { billingStatusUpdate, isOperatorHeld, type TenantStatusState } from '@/lib/billing/tenant-status-guard';
import { planFromPriceId, priceIdFromSubscription } from '@/lib/stripe-plan-resolution';
import { logger } from '@/lib/logger';

export interface StripeSubscriptionLike extends RecordableStripeSubscription {
  id?: string;
  status?: string;
  customer?: string | { id?: string } | null;
  metadata?: { tenant_id?: string };
  items?: { data?: Array<{ price?: { id?: string } } | null> } | null;
}

export type TenantBillingState = TenantStatusState & { id?: string; stripeSubscriptionId?: string | null };

/**
 * #1463: Stripe subscription status mapped EXPLICITLY with a safe default. Only paying or
 * trialing states may make a tenant `active`; `incomplete`, `paused` and unknown future
 * statuses fail safe to `past_due`.
 */
export function tenantStatusFromStripe(status: string | undefined): string {
  switch (status) {
    case 'active':
    case 'trialing':
      // cancel_at_period_end subscriptions stay active until the period ends.
      return 'active';
    case 'canceled':
    case 'unpaid':
    case 'incomplete_expired':
      return 'cancelled';
    default:
      // past_due, incomplete, paused, unknown.
      return 'past_due';
  }
}

/** An event may move the tenant only for its current subscription (or when it has none). */
export function isCurrentSubscription(state: TenantBillingState | null, subscriptionId: string | undefined): boolean {
  const current = state?.stripeSubscriptionId;
  return !current || current === subscriptionId;
}

export type SubscriptionEvent = 'created' | 'updated' | 'deleted';

/**
 * Apply one subscription event to the tenant the route resolved (`state` is the route's
 * context-free read of that tenant: `tenants_read_all` is USING (true)).
 */
export async function handleSubscriptionEvent(
  kind: SubscriptionEvent,
  tenantId: string,
  state: TenantBillingState | null,
  subscription: StripeSubscriptionLike,
  eventCreated: number | undefined,
  billing: BillingWebhookReporter,
): Promise<void> {
  const label = `customer.subscription.${kind}`;
  if (!state) {
    // Retrying cannot conjure the row; ack and say so (as applyTenantBillingPatch would).
    billing.report(tenantId, label, 'unknown_tenant');
    return;
  }
  const current = isCurrentSubscription(state, subscription.id);
  const nuCrmStatus = kind === 'deleted' ? 'cancelled' : tenantStatusFromStripe(subscription.status);
  // #2303: an unmapped price yields null, which leaves planId untouched (never guessed).
  const planId = kind === 'deleted' ? null : planFromPriceId(priceIdFromSubscription(subscription));

  // #2530/#3403: the row and the tenant commit together, inside the workspace the event names.
  await withBillingWebhookContext(tenantId, async (tx) => {
    const outcome = current
      ? await recordStripeSubscription(tx, tenantId, {
        // A deleted subscription has nothing left to cancel at period end.
        subscription: kind === 'deleted' ? { ...subscription, cancel_at_period_end: false } : subscription,
        planId,
        status: nuCrmStatus,
        eventCreated,
      })
      : 'other_subscription';
    if (!subscriptionEventApplies(outcome)) {
      logger.info(`[Stripe] ${label} for ${subscription.id ?? 'unknown'} not applied to tenant ${tenantId}: ${outcome}`);
      return;
    }
    // `created` only records the row: activation is checkout.session.completed's job, and a
    // new subscription is `incomplete` until its first payment.
    if (kind === 'created') return;

    if (kind === 'deleted') {
      billing.report(tenantId, label, await applyTenantBillingPatch(tx, tenantId, {
        planId: 'free',
        // Downgrade, don't lock — and leave an operator's suspension in place.
        ...(isOperatorHeld(state) ? {} : { status: 'active' }),
        stripeSubscriptionId: null,
        billingType: 'trial',
        updatedAt: new Date(),
      }));
      return;
    }

    // Do not resurrect a workspace an operator suspended or a prior event cancelled.
    const status = billingStatusUpdate(state, nuCrmStatus);
    billing.report(tenantId, label, await applyTenantBillingPatch(tx, tenantId, {
      ...(planId ? { planId } : {}),
      ...(status ? { status } : {}),
      updatedAt: new Date(),
    }));
  });

  logger.info(`[Stripe] Tenant ${tenantId} ${label}: stripeStatus=${subscription.status} -> ${nuCrmStatus}, plan=${planId}, current=${current}`);
}
