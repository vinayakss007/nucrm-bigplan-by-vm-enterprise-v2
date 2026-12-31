/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * May a workspace's public forms be served to anonymous visitors?
 *
 * The public form GET (and its analytics POST) used to answer only
 * `status === 'active'`. Every new workspace starts as `trialing`
 * (drizzle/schema/core.ts tenants.status default), so hosted and embedded
 * forms showed "temporarily unavailable" for the whole trial.
 *
 * The rule now follows the page lock in lib/tenant/context.ts: a trial is
 * usable until `trial_ends_at` passes (or the status becomes `trial_expired`),
 * and `past_due` keeps working there as a grace state. A soft-deleted
 * workspace (`deleted_at` set) and `suspended` / `cancelled` ones are refused.
 * Any other status is refused too, so an unknown state fails closed.
 */
export interface PublicFormTenantState {
  status: string | null;
  trialEndsAt: Date | string | null;
  deletedAt: Date | string | null;
}

const SERVABLE_STATUSES = new Set(['active', 'trialing', 'past_due']);

export function isTenantServingPublicForms(
  tenant: PublicFormTenantState,
  now: number = Date.now(),
): boolean {
  if (tenant.deletedAt) return false;
  if (!tenant.status || !SERVABLE_STATUSES.has(tenant.status)) return false;
  if (tenant.status === 'trialing' && tenant.trialEndsAt) {
    const ends = new Date(tenant.trialEndsAt).getTime();
    if (Number.isNaN(ends) || ends < now) return false;
  }
  return true;
}
