/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Display names for plan ids.
 *
 * Plan ids are stored on tenants and used by checkout, Stripe/Razorpay price
 * mapping and module gating, so they never change. The names customers see
 * did change: id `starter` is sold as "Pro" and id `pro` as "Business"
 * (scripts/seed/plans.ts). Pages that only have the id use this to show the
 * right name; prefer the plan row's own `name` when you have it, because a
 * super admin can rename a plan.
 *
 * Client-safe: no server imports.
 */

export const PLAN_LABELS: Readonly<Record<string, string>> = {
  free: 'Free',
  starter: 'Pro',
  pro: 'Business',
  enterprise: 'Enterprise',
  lifetime: 'Lifetime',
};

/** Every plan id a tenant can be assigned, in display order. */
export const PLAN_IDS: readonly string[] = Object.keys(PLAN_LABELS);

/** Display name for a plan id. Unknown ids are returned as-is. */
export function planLabel(planId: string | null | undefined): string {
  if (!planId) return '';
  return PLAN_LABELS[planId] ?? planId;
}
