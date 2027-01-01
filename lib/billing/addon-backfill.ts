/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Backfill of add-on purchase records (#5293), driven by scripts/backfill-addon-purchases.ts.
 *
 * The add-on gate (lib/modules/addon-entitlement.ts) reads `module_addon.purchased` rows in
 * billing_events, which only the Stripe webhook writes from #5293 on. Tenants who bought an
 * add-on before that have a live Stripe subscription and no row, so a disable followed by a
 * re-enable would be refused. Their subscriptions also lack `metadata.type`/`module_id`
 * (createCheckoutSession only copied metadata onto the subscription when there was a trial), so
 * later subscription and invoice events for them still reach the plan handlers.
 *
 * Which subscriptions are add-ons. There is no add-on price catalog: the add-on checkout
 * (app/api/tenant/billing/modules) sends an inline `price_data`, so Stripe mints a new price and
 * product per checkout and no configured price id exists to match on. A subscription is matched,
 * in this order, by
 *   1. its own metadata (`type: 'module_addon'`, `module_id`), set since #5293;
 *   2. the Checkout Session that created it, whose metadata always carried `module_id`;
 *   3. its product name, `<module name> add-on` as built by {@link addonProductName} from the
 *      module registry.
 * A subscription whose price is in the STRIPE_PRICE_* plan catalog is a plan and never matched.
 *
 * Writes (only with `apply`): one `module_addon.purchased` row per active/trialing add-on
 * subscription that has no purchase as its latest ledger row (idempotent, re-checked inside the
 * write transaction), then the add-on metadata onto the Stripe subscription so its future events
 * are routed as add-on events.
 */
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { billingEvents, tenants } from '@/drizzle/schema';
import { modules, tenantModules } from '@/drizzle/schema/modules';
import { addonEventForStatus, addonModuleFromMetadata, latestForSubscription } from '@/lib/billing/addon-subscriptions';
import { billingWebhookTenant, withBillingWebhookContext } from '@/lib/db/billing-webhook-context';
import { NO_TENANT_SENTINEL, NO_USER_SENTINEL, withTenantContext, type RlsTransaction } from '@/lib/db/rls';
import { ADDON_ENDED_EVENT, ADDON_PURCHASED_EVENT, isPaidAddon } from '@/lib/modules/addon-entitlement';
import { getDefaultModulesForPlan } from '@/lib/modules/auto-install';
import { BUILTIN_MODULES } from '@/lib/modules/registry';
import { planFromPriceId } from '@/lib/stripe-plan-resolution';
import { stripeFetch } from '@/lib/stripe';

/** Product name of an add-on checkout; the backfill matches legacy subscriptions on it. */
export function addonProductName(moduleName: string): string {
  return `${moduleName} add-on`;
}

type Metadata = Record<string, string | undefined>;
type PlanPricing = Parameters<typeof isPaidAddon>[0];

export interface BackfillStripePrice {
  id?: string;
  product?: string | { id?: string; name?: string } | null;
  unit_amount?: number | null;
  currency?: string | null;
}

export interface BackfillStripeSubscription {
  id: string;
  status?: string;
  customer?: string | { id?: string } | null;
  metadata?: Metadata | null;
  items?: { data?: Array<{ price?: BackfillStripePrice | null; quantity?: number | null } | null> } | null;
}

/** The Stripe calls the backfill makes. Injected so tests run without Stripe. */
export interface BackfillStripeClient {
  listSubscriptions(startingAfter?: string): Promise<{ data: BackfillStripeSubscription[]; has_more?: boolean }>;
  checkoutSessionMetadata(subscriptionId: string): Promise<Metadata | null>;
  productName(productId: string): Promise<string | null>;
  setSubscriptionMetadata(subscriptionId: string, metadata: Record<string, string>): Promise<void>;
}

/** The real client, on lib/stripe.ts's `stripeFetch` (throws StripeNotConfiguredError without a key). */
export function createStripeBackfillClient(): BackfillStripeClient {
  const products = new Map<string, string | null>();
  return {
    async listSubscriptions(startingAfter) {
      const after = startingAfter ? `&starting_after=${encodeURIComponent(startingAfter)}` : '';
      return stripeFetch(`/subscriptions?status=all&limit=100${after}`);
    },
    async checkoutSessionMetadata(subscriptionId) {
      const res = await stripeFetch<{ data?: Array<{ metadata?: Metadata | null }> }>(
        `/checkout/sessions?subscription=${encodeURIComponent(subscriptionId)}&limit=1`);
      return res.data?.[0]?.metadata ?? null;
    },
    async productName(productId) {
      if (!products.has(productId)) {
        const product = await stripeFetch<{ name?: string }>(`/products/${encodeURIComponent(productId)}`);
        products.set(productId, typeof product.name === 'string' ? product.name : null);
      }
      return products.get(productId) ?? null;
    },
    async setSubscriptionMetadata(subscriptionId, metadata) {
      await stripeFetch(`/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: 'POST', params: { metadata } });
    },
  };
}

export type AddonMatch = 'subscription_metadata' | 'checkout_session' | 'product_name';

export interface AddonCandidate {
  subscriptionId: string;
  stripeStatus: string;
  tenantId: string;
  moduleId: string;
  match: AddonMatch;
  /** `recorded`: the newest ledger row for the subscription is already a purchase. */
  ledger: 'recorded' | 'missing';
  /** The tenant_modules row the purchase covers. */
  tenantModule: 'active' | 'disabled' | 'not_installed';
  /** Subscription metadata lacks the add-on keys, so its events still reach the plan handlers. */
  metadataMissing: boolean;
  /** tenants.stripe_subscription_id names this add-on (the pre-#5293 checkout overwrote it). */
  tenantSubscriptionIdIsAddon: boolean;
  amount: string | null;
  currency: string;
}

export interface SkippedSubscription {
  subscriptionId: string;
  reason: 'plan_price' | 'not_an_addon' | 'no_tenant' | 'not_live' | 'unknown_module';
  detail?: string;
}

export interface BackfillPlan {
  scanned: number;
  candidates: AddonCandidate[];
  skipped: SkippedSubscription[];
}

function customerId(sub: BackfillStripeSubscription): string | null {
  const raw = sub.customer;
  const id = typeof raw === 'string' ? raw : raw?.id;
  return id || null;
}

const MODULE_BY_PRODUCT_NAME = new Map(BUILTIN_MODULES.map(m => [addonProductName(m.name), m.id]));

/** Which add-on a subscription pays for, and how that was decided; null for a non-add-on. */
export async function identifyAddon(
  sub: BackfillStripeSubscription,
  stripe: BackfillStripeClient,
): Promise<{ moduleId: string; match: AddonMatch; tenantClaim: string | null } | { plan: string } | null> {
  const own = addonModuleFromMetadata(sub.metadata);
  if (own) return { moduleId: own, match: 'subscription_metadata', tenantClaim: sub.metadata?.['tenant_id'] ?? null };

  const prices = (sub.items?.data ?? []).map(i => i?.price).filter((p): p is BackfillStripePrice => !!p);
  for (const price of prices) {
    const plan = planFromPriceId(price.id);
    if (plan) return { plan };
  }

  const session = await stripe.checkoutSessionMetadata(sub.id);
  const fromSession = addonModuleFromMetadata(session);
  if (fromSession) return { moduleId: fromSession, match: 'checkout_session', tenantClaim: session?.['tenant_id'] ?? null };

  for (const price of prices) {
    const product = price.product;
    const name = typeof product === 'string'
      ? await stripe.productName(product)
      : product?.name ?? (product?.id ? await stripe.productName(product.id) : null);
    const moduleId = name ? MODULE_BY_PRODUCT_NAME.get(name) : undefined;
    if (moduleId) return { moduleId, match: 'product_name', tenantClaim: null };
  }
  return null;
}

/**
 * `tenants` and `modules` are read through `tenants_read_all` / `modules_read_all`, both
 * `USING (true)`. A context that names no workspace and no actor is enough, and keeps this file
 * off the raw client (#3405).
 */
function withCatalogRead<T>(fn: (tx: RlsTransaction) => Promise<T>): Promise<T> {
  return withTenantContext(NO_TENANT_SENTINEL, NO_USER_SENTINEL, fn);
}

/** The tenant a subscription belongs to: its metadata claim if that tenant exists, else its customer. */
async function resolveTenant(claim: string | null, customer: string | null) {
  const claimed = billingWebhookTenant(claim);
  return withCatalogRead(async (tx) => {
    if (claimed) {
      const row = await tx.query.tenants.findFirst({ where: eq(tenants.id, claimed), columns: { id: true, stripeSubscriptionId: true } });
      if (row) return row;
    }
    if (!customer) return null;
    return (await tx.query.tenants.findFirst({
      where: eq(tenants.stripeCustomerId, customer),
      columns: { id: true, stripeSubscriptionId: true },
    })) ?? null;
  });
}

function hasAddonMetadata(sub: BackfillStripeSubscription, tenantId: string, moduleId: string): boolean {
  const m = sub.metadata ?? {};
  return m['type'] === 'module_addon' && m['module_id'] === moduleId && m['tenant_id'] === tenantId;
}

/** Read-only: every add-on subscription in Stripe and what the database holds for it. */
export async function planAddonBackfill(stripe: BackfillStripeClient): Promise<BackfillPlan> {
  const plan: BackfillPlan = { scanned: 0, candidates: [], skipped: [] };
  let after: string | undefined;
  for (;;) {
    const page = await stripe.listSubscriptions(after);
    for (const sub of page.data) {
      plan.scanned++;
      const found = await identifyAddon(sub, stripe);
      if (!found) { plan.skipped.push({ subscriptionId: sub.id, reason: 'not_an_addon' }); continue; }
      if ('plan' in found) { plan.skipped.push({ subscriptionId: sub.id, reason: 'plan_price', detail: found.plan }); continue; }
      if (!BUILTIN_MODULES.some(m => m.id === found.moduleId)) {
        plan.skipped.push({ subscriptionId: sub.id, reason: 'unknown_module', detail: found.moduleId });
        continue;
      }
      if (addonEventForStatus(sub.status, false) !== ADDON_PURCHASED_EVENT) {
        plan.skipped.push({ subscriptionId: sub.id, reason: 'not_live', detail: `${found.moduleId}, stripe status ${sub.status ?? 'unknown'}` });
        continue;
      }
      const tenant = await resolveTenant(found.tenantClaim, customerId(sub));
      if (!tenant) {
        plan.skipped.push({ subscriptionId: sub.id, reason: 'no_tenant', detail: `${found.moduleId}, customer ${customerId(sub) ?? 'none'}` });
        continue;
      }
      const { latest, row } = await withBillingWebhookContext(tenant.id, async (tx) => ({
        latest: await latestForSubscription(tx, tenant.id, sub.id, [ADDON_PURCHASED_EVENT, ADDON_ENDED_EVENT]),
        row: await tx.query.tenantModules.findFirst({
          where: and(eq(tenantModules.tenantId, tenant.id), eq(tenantModules.moduleId, found.moduleId), isNull(tenantModules.deletedAt)),
          columns: { status: true },
        }),
      }));
      const price = sub.items?.data?.[0]?.price;
      const cents = typeof price?.unit_amount === 'number' && price.unit_amount >= 0
        ? price.unit_amount * (sub.items?.data?.[0]?.quantity ?? 1) : null;
      plan.candidates.push({
        subscriptionId: sub.id,
        stripeStatus: sub.status ?? 'unknown',
        tenantId: tenant.id,
        moduleId: found.moduleId,
        match: found.match,
        ledger: latest?.eventType === ADDON_PURCHASED_EVENT ? 'recorded' : 'missing',
        tenantModule: !row ? 'not_installed' : row.status === 'active' ? 'active' : 'disabled',
        metadataMissing: !hasAddonMetadata(sub, tenant.id, found.moduleId),
        tenantSubscriptionIdIsAddon: tenant.stripeSubscriptionId === sub.id,
        amount: cents === null ? null : (cents / 100).toFixed(2),
        currency: typeof price?.currency === 'string' ? price.currency : 'usd',
      });
    }
    if (!page.has_more || page.data.length === 0) break;
    after = page.data[page.data.length - 1]?.id;
  }
  return plan;
}

export interface BackfillApplyResult {
  ledgerWritten: number;
  ledgerAlreadyRecorded: number;
  metadataCopied: number;
}

/**
 * Write what the plan found missing. The ledger write re-reads the latest row inside its own
 * transaction, so a webhook that recorded the purchase since the plan was made, or a second run,
 * writes nothing. The ledger goes first: if the Stripe call then fails, a re-run copies the
 * metadata and skips the row.
 */
export async function applyAddonBackfill(plan: BackfillPlan, stripe: BackfillStripeClient): Promise<BackfillApplyResult> {
  const result: BackfillApplyResult = { ledgerWritten: 0, ledgerAlreadyRecorded: 0, metadataCopied: 0 };
  for (const c of plan.candidates) {
    const wrote = await withBillingWebhookContext(c.tenantId, async (tx) => {
      const latest = await latestForSubscription(tx, c.tenantId, c.subscriptionId, [ADDON_PURCHASED_EVENT, ADDON_ENDED_EVENT]);
      if (latest?.eventType === ADDON_PURCHASED_EVENT) return false;
      await tx.insert(billingEvents).values({
        tenantId: c.tenantId,
        eventType: ADDON_PURCHASED_EVENT,
        amount: c.amount,
        currency: c.currency,
        stripeSubscriptionId: c.subscriptionId,
        metadata: { module_id: c.moduleId, source: 'backfill-addon-purchases', match: c.match, stripe_status: c.stripeStatus },
      });
      return true;
    });
    if (wrote) result.ledgerWritten++;
    else result.ledgerAlreadyRecorded++;

    if (c.metadataMissing) {
      await stripe.setSubscriptionMetadata(c.subscriptionId, { tenant_id: c.tenantId, type: 'module_addon', module_id: c.moduleId });
      result.metadataCopied++;
    }
  }
  return result;
}

/** An add-on that is active for a tenant with no live purchase record (grandfathered). */
export interface GrandfatheredAddon {
  tenantId: string;
  tenantName: string;
  plan: string;
  moduleId: string;
  /** Newest ledger row for the module, if any (`module_addon.ended` means it lapsed). */
  lastLedgerEvent: string | null;
}

/**
 * Grandfathering report. Add-ons installed before the purchase ledger existed keep working
 * (the install gate lets an active row through and logs GRANDFATHERED_ADDON_LOG); this lists
 * them all so the owner can backfill, charge or switch them off. A row counts when it is
 * active, not super-admin forced, the module is a paid add-on on the tenant's current plan
 * (isPaidAddon), and the newest add-on ledger row for it is not a purchase.
 *
 * tenant_modules and billing_events are FORCE RLS with only a tenant arm, so there is no
 * cross-tenant read; each tenant that could hold a paid add-on is read in its own context.
 */
export async function findGrandfatheredAddons(): Promise<GrandfatheredAddon[]> {
  const { tenantRows, moduleRows } = await withCatalogRead(async (tx) => ({
    tenantRows: await tx.select({ id: tenants.id, name: tenants.name, planId: tenants.planId }).from(tenants).where(isNull(tenants.deletedAt)),
    moduleRows: await tx.select({ id: modules.id, manifest: modules.manifest }).from(modules),
  }));
  const savedPricing = new Map(moduleRows.map(r => [r.id, (r.manifest as { pricing?: PlanPricing } | null)?.pricing]));

  const out: GrandfatheredAddon[] = [];
  for (const tenant of tenantRows) {
    const plan = tenant.planId || 'free';
    const defaults = getDefaultModulesForPlan(plan);
    const paid = BUILTIN_MODULES
      .filter(m => isPaidAddon(savedPricing.get(m.id) || m.pricing, plan, m.id, defaults))
      .map(m => m.id);
    if (paid.length === 0) continue;

    const { active, ledger } = await withTenantContext(tenant.id, NO_USER_SENTINEL, async (tx) => ({
      active: await tx
        .select({ moduleId: tenantModules.moduleId })
        .from(tenantModules)
        .where(and(
          eq(tenantModules.tenantId, tenant.id),
          inArray(tenantModules.moduleId, paid),
          eq(tenantModules.status, 'active'),
          isNull(tenantModules.deletedAt),
          or(isNull(tenantModules.forceEnabled), eq(tenantModules.forceEnabled, false)),
        )),
      ledger: await tx
        .select({ eventType: billingEvents.eventType, moduleId: sql<string>`${billingEvents.metadata}->>'module_id'` })
        .from(billingEvents)
        .where(and(
          eq(billingEvents.tenantId, tenant.id),
          inArray(billingEvents.eventType, [ADDON_PURCHASED_EVENT, ADDON_ENDED_EVENT]),
        ))
        .orderBy(desc(billingEvents.createdAt)),
    }));
    for (const { moduleId } of active) {
      const latest = ledger.find(l => l.moduleId === moduleId)?.eventType ?? null;
      if (latest === ADDON_PURCHASED_EVENT) continue;
      out.push({ tenantId: tenant.id, tenantName: tenant.name, plan, moduleId, lastLedgerEvent: latest });
    }
  }
  return out;
}
