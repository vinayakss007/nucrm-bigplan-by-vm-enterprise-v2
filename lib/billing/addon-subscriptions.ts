/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Stripe events for module add-on subscriptions.
 *
 * POST /api/tenant/billing/modules opens a Checkout session with
 * `metadata: { type: 'module_addon', module_id }` and an inline price. Before this module the
 * webhook treated that session like a plan checkout: the inline price is not in the
 * STRIPE_PRICE_* catalog, so plan resolution failed closed and set the tenant to `past_due`,
 * overwrote `tenants.stripe_subscription_id` with the add-on's subscription, and recorded no
 * purchase. Later `customer.subscription.updated/deleted` events for the add-on subscription
 * moved the tenant's own status, and a cancelled add-on downgraded the whole tenant to free.
 *
 * Add-on events now write only the entitlement ledger read by
 * `ModuleRegistry.checkAddonEntitlement` (lib/modules/addon-entitlement.ts) and never touch
 * the tenant's plan, status or subscription id.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { billingEvents } from '@/drizzle/schema';
import { withBillingWebhookContext } from '@/lib/db/billing-webhook-context';
import type { RlsTransaction } from '@/lib/db/rls';
import { ADDON_ENDED_EVENT, ADDON_PURCHASED_EVENT } from '@/lib/modules/addon-entitlement';

interface AddonMetadata {
  type?: string;
  module_id?: string;
}

export interface AddonCheckoutLike {
  id?: string;
  customer?: string | null;
  subscription?: string | { id?: string } | null;
  metadata?: AddonMetadata;
  amount_total?: number | null;
  currency?: string | null;
}

export interface AddonSubscriptionLike {
  id?: string;
  status?: string;
  metadata?: AddonMetadata;
}

/** The module an add-on checkout/subscription was bought for, or null for a plan payload. */
export function addonModuleFromMetadata(metadata: AddonMetadata | null | undefined): string | null {
  if (metadata?.type !== 'module_addon') return null;
  const moduleId = typeof metadata.module_id === 'string' ? metadata.module_id.trim() : '';
  return moduleId || null;
}

/** Ledger event an add-on subscription in this state should leave as the latest, or null for no change. */
export function addonEventForStatus(status: string | undefined, deleted: boolean): string | null {
  if (deleted) return ADDON_ENDED_EVENT;
  if (status === 'active' || status === 'trialing') return ADDON_PURCHASED_EVENT;
  if (status === 'canceled' || status === 'unpaid' || status === 'incomplete_expired') return ADDON_ENDED_EVENT;
  // past_due / incomplete / paused: keep whatever the ledger says until Stripe settles it.
  return null;
}

/** Newest add-on ledger row for one Stripe subscription, of the given event types. */
async function latestForSubscription(ledgerTx: RlsTransaction, tenantId: string, subscriptionId: string, types: string[]) {
  const [latest] = await ledgerTx
    .select({ eventType: billingEvents.eventType })
    .from(billingEvents)
    .where(and(
      eq(billingEvents.tenantId, tenantId),
      eq(billingEvents.stripeSubscriptionId, subscriptionId),
      inArray(billingEvents.eventType, types),
    ))
    .orderBy(desc(billingEvents.createdAt))
    .limit(1);
  return latest;
}

type LedgerRow = typeof billingEvents.$inferInsert;

async function appendLedger(ledgerTx: RlsTransaction, row: LedgerRow): Promise<void> {
  await ledgerTx.insert(billingEvents).values(row);
}

/**
 * checkout.session.completed for an add-on: record the purchase. Idempotent per subscription,
 * because a `customer.subscription.updated` can arrive first and record it already.
 */
export async function recordAddonCheckout(tenantId: string, session: AddonCheckoutLike): Promise<void> {
  const moduleId = addonModuleFromMetadata(session.metadata);
  if (!moduleId) return;
  const subscriptionId = typeof session.subscription === 'string'
    ? session.subscription
    : session.subscription?.id ?? null;
  const cents = typeof session.amount_total === 'number' && session.amount_total >= 0 ? session.amount_total : null;

  await withBillingWebhookContext(tenantId, async (tx) => {
    if (subscriptionId && await latestForSubscription(tx, tenantId, subscriptionId, [ADDON_PURCHASED_EVENT])) return;
    await appendLedger(tx, {
      tenantId,
      eventType: ADDON_PURCHASED_EVENT,
      amount: cents === null ? null : (cents / 100).toFixed(2),
      currency: typeof session.currency === 'string' ? session.currency : 'usd',
      stripeSubscriptionId: subscriptionId,
      metadata: { module_id: moduleId, checkout_session_id: session.id ?? null, source: 'checkout.session.completed' },
    });
  });
}

/**
 * customer.subscription.updated/deleted: if the subscription is an add-on, move its entitlement
 * and return true so the caller skips the plan handling. Returns false for plan subscriptions.
 *
 * An add-on is recognised by the subscription's own metadata, which createCheckoutSession
 * copies from the session (`subscription_data.metadata`). Add-on subscriptions created before
 * that copy existed carry no metadata and no ledger row, so they still reach the plan handler.
 */
export async function applyAddonSubscriptionEvent(
  tenantId: string,
  subscription: AddonSubscriptionLike,
  deleted: boolean,
): Promise<boolean> {
  const moduleId = addonModuleFromMetadata(subscription.metadata);
  const subscriptionId = subscription.id;
  if (!moduleId || !subscriptionId) return false;

  const next = addonEventForStatus(subscription.status, deleted);
  if (!next) return true;
  await withBillingWebhookContext(tenantId, async (tx) => {
    const latest = await latestForSubscription(tx, tenantId, subscriptionId, [ADDON_PURCHASED_EVENT, ADDON_ENDED_EVENT]);
    if (latest?.eventType === next) return;
    await appendLedger(tx, {
      tenantId,
      eventType: next,
      stripeSubscriptionId: subscriptionId,
      metadata: {
        module_id: moduleId,
        stripe_status: subscription.status ?? null,
        source: deleted ? 'customer.subscription.deleted' : 'customer.subscription.updated',
      },
    });
  });
  return true;
}
