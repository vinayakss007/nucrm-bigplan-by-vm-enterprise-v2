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
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { billingEvents } from '@/drizzle/schema';
import { tenantModules } from '@/drizzle/schema/modules';
import { withBillingWebhookContext } from '@/lib/db/billing-webhook-context';
import type { RlsTransaction } from '@/lib/db/rls';
import { logger } from '@/lib/logger';
import { logError } from '@/lib/errors-server';
import { sendAdminTelegram } from '@/lib/telegram-admin';
import { ADDON_ENDED_EVENT, ADDON_PURCHASED_EVENT } from '@/lib/modules/addon-entitlement';
import { paidAddonOnPlan } from '@/lib/modules/registry';

interface AddonMetadata {
  // Stripe metadata on these events also carries the resolving workspace id.
  tenant_id?: string;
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
export async function latestForSubscription(ledgerTx: RlsTransaction, tenantId: string, subscriptionId: string, types: string[]) {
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
    if (next === ADDON_ENDED_EVENT) await disableEndedAddon(tx, tenantId, moduleId, subscriptionId);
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

/** Stripe subscriptions whose newest ledger row for this module is a purchase. */
async function liveAddonSubscriptions(ledgerTx: RlsTransaction, tenantId: string, moduleId: string): Promise<Set<string>> {
  const rows = await ledgerTx
    .select({ eventType: billingEvents.eventType, subscriptionId: billingEvents.stripeSubscriptionId })
    .from(billingEvents)
    .where(and(
      eq(billingEvents.tenantId, tenantId),
      inArray(billingEvents.eventType, [ADDON_PURCHASED_EVENT, ADDON_ENDED_EVENT]),
      sql`${billingEvents.metadata}->>'module_id' = ${moduleId}`,
    ))
    .orderBy(desc(billingEvents.createdAt));
  const seen = new Set<string>();
  const live = new Set<string>();
  for (const row of rows) {
    if (!row.subscriptionId || seen.has(row.subscriptionId)) continue;
    seen.add(row.subscriptionId);
    if (row.eventType === ADDON_PURCHASED_EVENT) live.add(row.subscriptionId);
  }
  return live;
}

/** What happened to the tenant's module when its add-on subscription ended. */
export type EndedAddonOutcome = 'disabled' | 'not_paid_on_plan' | 'other_live_subscription' | 'nothing_to_disable';

/**
 * #5305: an add-on that is no longer paid for stops working. Called in the webhook transaction
 * that records `module_addon.ended`, before that row is written. Soft: the row goes to
 * `disabled` like ModuleRegistry.disable, so settings and the module's data stay. Kept active:
 * a super-admin override (`force_enabled`), a module the current plan includes or prices at
 * zero (the tenant no longer needs the add-on), and a module another live add-on subscription
 * still pays for.
 */
export async function disableEndedAddon(
  endTx: RlsTransaction,
  tenantId: string,
  moduleId: string,
  endedSubscriptionId: string,
): Promise<EndedAddonOutcome> {
  const { paid, plan } = await paidAddonOnPlan(endTx, tenantId, moduleId);
  if (!paid) {
    logger.info('[billing] add-on ended; module kept, the plan includes it', { tenantId, moduleId, plan });
    return 'not_paid_on_plan';
  }
  const live = await liveAddonSubscriptions(endTx, tenantId, moduleId);
  live.delete(endedSubscriptionId);
  if (live.size > 0) {
    logger.info('[billing] add-on ended; module kept, another add-on subscription pays for it', { tenantId, moduleId, subscriptions: [...live] });
    return 'other_live_subscription';
  }
  const result = await endTx
    .update(tenantModules)
    .set({ status: 'disabled', updatedAt: new Date() })
    .where(and(
      eq(tenantModules.tenantId, tenantId),
      eq(tenantModules.moduleId, moduleId),
      eq(tenantModules.status, 'active'),
      isNull(tenantModules.deletedAt),
      or(isNull(tenantModules.forceEnabled), eq(tenantModules.forceEnabled, false)),
    ));
  const moved = (result as { rowCount?: number | null }).rowCount ?? 0;
  logger.info(moved > 0
    ? '[billing] add-on ended; module disabled (data kept)'
    : '[billing] add-on ended; nothing disabled (not active, or a super-admin override keeps it)',
  { tenantId, moduleId, subscriptionId: endedSubscriptionId });
  return moved > 0 ? 'disabled' : 'nothing_to_disable';
}

export interface AddonInvoiceLike {
  subscription?: string | { id?: string } | null;
  /** Stripe API 2022-11 to 2025-02: the subscription's metadata, copied onto the invoice. */
  subscription_details?: { metadata?: AddonMetadata | null } | null;
  /** Stripe API 2025-03 (basil) and later moved both under `parent`. */
  parent?: { subscription_details?: { subscription?: string | { id?: string } | null; metadata?: AddonMetadata | null } | null } | null;
}

function invoiceSubscriptionId(invoice: AddonInvoiceLike): string | null {
  const raw = invoice.subscription ?? invoice.parent?.subscription_details?.subscription ?? null;
  const id = typeof raw === 'string' ? raw : raw?.id;
  return id || null;
}

/**
 * #5305: the module an invoice's subscription was bought for, or null for a plan invoice.
 * The subscription's metadata decides, as for subscription events. A subscription the ledger
 * already knows as an add-on (for example one backfilled before Stripe echoed the metadata)
 * also counts, so its invoices cannot move the tenant's status either.
 */
export async function addonModuleForInvoice(tenantId: string, invoice: AddonInvoiceLike): Promise<string | null> {
  const fromMetadata = addonModuleFromMetadata(invoice.subscription_details?.metadata)
    ?? addonModuleFromMetadata(invoice.parent?.subscription_details?.metadata);
  if (fromMetadata) return fromMetadata;

  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId) return null;
  const [known] = await withBillingWebhookContext(tenantId, (tx) => tx
    .select({ metadata: billingEvents.metadata })
    .from(billingEvents)
    .where(and(
      eq(billingEvents.tenantId, tenantId),
      eq(billingEvents.stripeSubscriptionId, subscriptionId),
      inArray(billingEvents.eventType, [ADDON_PURCHASED_EVENT, ADDON_ENDED_EVENT]),
    ))
    .limit(1));
  const moduleId = (known?.metadata as { module_id?: unknown } | null | undefined)?.module_id;
  return typeof moduleId === 'string' && moduleId ? moduleId : null;
}

/**
 * #5305: the Stripe webhook's invoice handlers call this first. For an add-on invoice it logs
 * (and, for a failed payment, alerts the admin) and returns true, so the caller leaves
 * tenants.status alone; Stripe's subscription events for the add-on end its entitlement if the
 * payment never lands. Returns false for a plan invoice.
 */
export async function handleAddonInvoice(
  tenantId: string,
  invoice: AddonInvoiceLike & { amount_paid?: number | null },
  outcome: 'payment_succeeded' | 'payment_failed',
): Promise<boolean> {
  const moduleId = await addonModuleForInvoice(tenantId, invoice);
  if (!moduleId) return false;
  if (outcome === 'payment_succeeded') {
    logger.info(`[Stripe] Add-on invoice paid for tenant ${tenantId} (module ${moduleId}); tenant status unchanged`);
    return true;
  }
  logger.warn(`[Stripe] Add-on payment failed for tenant ${tenantId} (module ${moduleId}); tenant status unchanged`);
  const amount = invoice.amount_paid ? `$${(invoice.amount_paid / 100).toFixed(2)}` : 'N/A';
  sendAdminTelegram({
    icon: '💳',
    title: 'Add-on Payment Failed',
    message: `Tenant: \`${tenantId}\`\nModule: ${moduleId}\nAmount: ${amount}\nTenant status unchanged`,
  }).catch((e) => void logError({ error: e, context: 'billing/addon-subscriptions payment-failed admin telegram', level: 'warning' }));
  return true;
}
