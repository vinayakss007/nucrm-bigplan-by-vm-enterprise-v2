/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — server-side read of the per-tenant AI action policy.
 *
 * The policy lives in the existing `tenants.settings` JSONB under
 * `ai_action_policy` (no migration):
 *
 *   { "default": "recommend",
 *     "actions": { "create_task": "change", "merge_delete": "never" } }
 *
 * `actions` overrides `default` per action kind. The pure vocabulary and
 * parser live in action-kinds.ts so client components can share them without
 * this module's database import.
 */
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema/core';
import { eq } from 'drizzle-orm';
import {
  AI_ACTION_POLICY_SETTINGS_KEY,
  parseAiActionPolicy,
  type AiActionPolicy,
} from './action-kinds';

export * from './action-kinds';

/** Read the tenant's policy from `tenants.settings`; defaults when unset. */
export async function getTenantAiActionPolicy(tenantId: string): Promise<AiActionPolicy> {
  const [row] = await db
    .select({ settings: tenants.settings })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  const settings = (row?.settings as Record<string, unknown> | null) ?? {};
  return parseAiActionPolicy(settings[AI_ACTION_POLICY_SETTINGS_KEY]);
}
