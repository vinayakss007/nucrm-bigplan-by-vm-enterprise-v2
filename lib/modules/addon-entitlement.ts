/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Paid module add-ons: what counts as one, and whether a tenant has paid for it.
 *
 * A module's manifest pricing (or the super-admin copy in `modules.manifest`) says, per plan,
 * whether the module is available and what it costs. `ModuleRegistry.checkPlanGate` only read
 * `enabled`, so a tenant admin could POST /api/tenant/modules and turn on a module that costs
 * money on their plan without ever reaching the checkout in /api/tenant/billing/modules.
 *
 * The purchase record is a ledger in `billing_events`, written only by the Stripe webhook
 * (lib/billing/addon-subscriptions.ts): `module_addon.purchased` when an add-on subscription
 * starts, `module_addon.ended` when it is cancelled or lapses. The latest row for
 * (tenant, module) decides. There is no dedicated table because the schema has none and no
 * tenant-facing route writes these event types.
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { billingEvents } from '@/drizzle/schema';
import type { RlsTransaction } from '@/lib/db/rls';

export const ADDON_PURCHASED_EVENT = 'module_addon.purchased';
export const ADDON_ENDED_EVENT = 'module_addon.ended';
export const ADDON_NOT_PURCHASED = 'ADDON_NOT_PURCHASED';

type PlanPricing = Record<string, { enabled?: boolean; price?: number } | undefined> | undefined;

/**
 * True when `moduleId` must be bought separately on `planId`: the plan lists a price above
 * zero for it AND the plan does not ship it as a default module. The defaults win because
 * signup installs them for free (lib/modules/auto-install.ts), so the price on those entries
 * is a list price, not a charge.
 */
export function isPaidAddon(
  pricing: PlanPricing,
  planId: string,
  moduleId: string,
  planDefaults: readonly string[],
): boolean {
  const entry = pricing?.[planId];
  if (!entry?.enabled) return false;
  if (!(typeof entry.price === 'number' && entry.price > 0)) return false;
  return !planDefaults.includes(moduleId);
}

/**
 * Whether the tenant holds a live purchase of the add-on: the newest ledger row for this
 * module is a purchase, not an end. Reads on the caller's transaction.
 */
export async function hasAddonEntitlement(entitlementTx: RlsTransaction, tenantId: string, moduleId: string): Promise<boolean> {
  const [latest] = await entitlementTx
    .select({ eventType: billingEvents.eventType })
    .from(billingEvents)
    .where(and(
      eq(billingEvents.tenantId, tenantId),
      inArray(billingEvents.eventType, [ADDON_PURCHASED_EVENT, ADDON_ENDED_EVENT]),
      sql`${billingEvents.metadata}->>'module_id' = ${moduleId}`,
    ))
    .orderBy(desc(billingEvents.createdAt))
    .limit(1);
  return latest?.eventType === ADDON_PURCHASED_EVENT;
}
