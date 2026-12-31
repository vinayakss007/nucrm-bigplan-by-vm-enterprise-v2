/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { logError } from '@/lib/errors-server';
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema';
import { eq, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { aiAutoFollowupBodySchema } from '@/lib/api/schemas/rest-1';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const [t] = await db
      .select({ settings: tenants.settings })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1);

    const stored = (((t?.settings as Record<string, unknown>) ?? {}).ai_auto_followup ?? {}) as Record<string, unknown>;
    const autoAiEnabled = stored.autoAiEnabled === true;

    return NextResponse.json({ autoAiEnabled });
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'aiTemplates', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    let raw: unknown;
    try { raw = await readJsonBody(req); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
    const parsed = validateBody(aiAutoFollowupBodySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

    const safe = { autoAiEnabled: body.autoAiEnabled };

    const guardResult = await concurrencyGuard(db, tenants, ctx.tenantId, ctx.tenantId, body.expectedUpdatedAt);
    if (guardResult) return guardResult;

    const [updated] = await db
      .update(tenants)
      .set({
        settings: sql`
          jsonb_set(
            COALESCE(${tenants.settings}, '{}'::jsonb),
            '{ai_auto_followup}',
            COALESCE(${tenants.settings}->'ai_auto_followup', '{}'::jsonb) || ${JSON.stringify(safe)}::jsonb
          )
        `,
      })
      .where(eq(tenants.id, ctx.tenantId))
      .returning({ id: tenants.id });

    if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'update_ai_auto_followup', entityType: 'tenant',
      newData: safe,
    });

    return NextResponse.json({ ok: true, autoAiEnabled: safe.autoAiEnabled });
  } catch (err) {
    void logError({ error: err, context: 'ai-auto-followup PATCH' });
    return apiError(err);
  }
});
