/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { cache } from '@/lib/cache/index';
import { logger } from '@/lib/logger';

export interface FlagDefinition {
  key: string;
  description: string;
  default: boolean;
  owner: string;
}

export interface FlagOverride {
  enabled: boolean;
  tenantIds?: string[];
  userIds?: string[];
  percentage?: number;
}

const DEFINED_FLAGS: FlagDefinition[] = [
  { key: 'dashboard-v2', description: 'New dashboard v2 with widget grid', default: true, owner: 'platform' },
  { key: 'ai-draft-emails', description: 'AI-powered email drafting in composer', default: false, owner: 'ai' },
  { key: 'bulk-export-csv', description: 'Enable bulk CSV export for contacts/deals', default: true, owner: 'platform' },
  { key: 'new-signup-flow', description: 'New simplified signup flow', default: false, owner: 'growth' },
  { key: 'audit-log-streaming', description: 'Real-time audit log streaming to Loki', default: false, owner: 'security' },
  { key: 'webhook-retry-v2', description: 'Exponential backoff retry for webhooks', default: true, owner: 'platform' },
  { key: 'sso-saml', description: 'SSO/SAML login (enterprise)', default: false, owner: 'enterprise' },
  { key: 'rate-limit-strict', description: 'Strict rate limiting for free tier', default: false, owner: 'platform' },
  { key: 'performance-tracing', description: 'Enable Sentry performance traces', default: true, owner: 'platform' },
  { key: 'maintenance-mode', description: 'Kill switch — blocks all non-admin traffic', default: false, owner: 'ops' },
  // A/B UI experiments (#4994). Every one is additive: A is the current UI and
  // stays the default; an override turns B on for a tenant, user or percentage.
  // Nothing is deleted while B is tested.
  { key: 'ui-mobile-table-cards', description: 'A/B: data tables render as stacked cards on phones', default: false, owner: 'ux' },
  { key: 'ui-mobile-bottom-sheet', description: 'A/B: dialogs become bottom sheets on phones', default: false, owner: 'ux' },
  { key: 'ui-record-next-action', description: 'A/B: record pages lead with a Next Action block', default: false, owner: 'ux' },
  { key: 'ui-empty-next-action', description: 'A/B: empty states offer the next action', default: false, owner: 'ux' },
  { key: 'ui-inline-create', description: 'A/B: create rows inline instead of in a modal', default: false, owner: 'ux' },
  { key: 'ui-nav-dedupe', description: 'A/B: one home per concept in navigation', default: false, owner: 'ux' },
  { key: 'ui-optimistic-mutations', description: 'A/B: optimistic list mutations with rollback', default: false, owner: 'ux' },
  { key: 'ui-dashboard-focus', description: 'A/B: phone dashboard prioritises today', default: false, owner: 'ux' },
  { key: 'ui-command-palette-v2', description: 'A/B: palette with recents and cross-record search', default: false, owner: 'ux' },
  { key: 'ui-density-toggle', description: 'A/B: user-selectable comfortable/compact density', default: false, owner: 'ux' },
];

/**
 * The A/B subset handed to the client harness (`AbFlagsProvider`). Only these
 * are serialized into the page; the rest of the flag configuration stays
 * server-side.
 */
export const AB_UI_FLAG_KEYS = DEFINED_FLAGS
  .map((flag) => flag.key)
  .filter((key) => key.startsWith('ui-'));

const CACHE_TTL = 30;

function hashUserId(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = ((hash << 5) - hash) + id.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

async function getFlagOverrides(): Promise<Record<string, FlagOverride>> {
  try {
    const raw = await cache.get<Record<string, FlagOverride>>('flags:overrides');
    return raw ?? {};
  } catch (e) {
    logger.error('[Flags] Failed to get flag overrides', { error: e instanceof Error ? e.message : String(e) });
    return {};
  }
}

export async function isEnabled(
  key: string,
  context?: { tenantId?: string; userId?: string },
  overrides?: Record<string, FlagOverride>
): Promise<boolean> {
  const def = DEFINED_FLAGS.find(f => f.key === key);
  if (!def) return false;

  const flagOverrides = overrides ?? await getFlagOverrides();
  const override = flagOverrides[key];
  if (!override) return def.default;

  if (!override.enabled) return false;

  if (override.tenantIds?.length && context?.tenantId) {
    if (override.tenantIds.includes(context.tenantId)) return true;
  }

  if (override.userIds?.length && context?.userId) {
    if (override.userIds.includes(context.userId)) return true;
  }

  if (override.percentage != null && context?.userId) {
    const bucket = hashUserId(context.userId) % 100;
    if (bucket < override.percentage) return true;
  }

  return def.default;
}

export async function setOverride(
  key: string,
  override: FlagOverride
): Promise<void> {
  const raw = await cache.get<Record<string, FlagOverride>>('flags:overrides');
  const overrides = raw ?? {};
  overrides[key] = override;
  await cache.set('flags:overrides', overrides, CACHE_TTL * 10);
}

export async function deleteOverride(key: string): Promise<void> {
  const raw = await cache.get<Record<string, FlagOverride>>('flags:overrides');
  const overrides = raw ?? {};
  delete overrides[key];
  await cache.set('flags:overrides', overrides, CACHE_TTL * 10);
}

export async function getAllFlags(
  context?: { tenantId?: string; userId?: string }
): Promise<Array<FlagDefinition & { enabled: boolean; override?: FlagOverride }>> {
  const overrides = await getFlagOverrides();
  return Promise.all(DEFINED_FLAGS.map(async def => ({
    ...def,
    enabled: await isEnabled(def.key, context, overrides),
  })));
}

export { DEFINED_FLAGS, CACHE_TTL };
