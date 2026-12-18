/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — the per-tenant AI action policy.
 *
 *   GET   /api/tenant/ai/action-policy   → { data: AiActionPolicy }
 *   PATCH /api/tenant/ai/action-policy   → { data: AiActionPolicy }
 *
 * Stored in the existing `tenants.settings` JSONB under `ai_action_policy`
 * (no migration). PATCH replaces the policy as a whole: the settings UI always
 * submits every action kind it renders, and a partial merge would make "this
 * kind is back to the default" impossible to express.
 *
 * Admin-only for the write; any member may read the effective policy.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema/core';
import { requireAuth } from '@/lib/auth/middleware';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { logAudit } from '@/lib/audit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import {
  AI_ACTION_POLICY_SETTINGS_KEY,
  isAiActionKind,
  isAiWriteMode,
  parseAiActionPolicy,
  type AiActionPolicy,
} from '@/lib/ai/action-kinds';
import { getTenantAiActionPolicy } from '@/lib/ai/action-policy';

const modeSchema = z.enum(['change', 'recommend', 'never']);

const policySchema = z.object({
  default: modeSchema,
  actions: z.record(z.string(), modeSchema).default({}),
});

/** Keep only kinds this build knows; drop everything else instead of storing it. */
function normalize(raw: z.infer<typeof policySchema>): AiActionPolicy {
  const actions: AiActionPolicy['actions'] = {};
  for (const [kind, mode] of Object.entries(raw.actions)) {
    if (isAiActionKind(kind) && isAiWriteMode(mode)) actions[kind] = mode;
  }
  return { default: raw.default, actions };
}

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const policy = await getTenantAiActionPolicy(ctx.tenantId);
    return NextResponse.json({ data: policy });
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await rateLimitMutating(req, 'aiActionPolicy', 'patch');
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const raw = await readJsonBody(req);
    const validated = validateBody(policySchema, raw);
    if (validated instanceof NextResponse) return validated;
    const policy = normalize(validated.data);

    const expectedUpdatedAt = ((raw as Record<string, unknown>).expectedUpdatedAt
      ?? (raw as Record<string, unknown>)._updated_at) as string | Date | null | undefined;
    const guard = concurrencyGuard(tenants, expectedUpdatedAt);

    // jsonb_set merges one key: other settings (providers, branding flags…)
    // are untouched, and the path is a bound parameter, not SQL text.
    const [row] = await db
      .update(tenants)
      .set({
        settings: sql`jsonb_set(COALESCE(${tenants.settings}, '{}'::jsonb), ${`{${AI_ACTION_POLICY_SETTINGS_KEY}}`}::text[], ${JSON.stringify(policy)}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(and(eq(tenants.id, ctx.tenantId), ...(guard ? [guard] : [])))
      .returning({ settings: tenants.settings });

    if (!row) return NextResponse.json(apiFail('CONFLICT', 'Conflicts with another update'), { status: 409 });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'update_ai_action_policy',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      newData: policy as unknown as Record<string, unknown>,
    });

    return NextResponse.json({ data: parseAiActionPolicy((row.settings as Record<string, unknown> | null)?.[AI_ACTION_POLICY_SETTINGS_KEY]) });
  } catch (err) {
    return apiError(err);
  }
});
