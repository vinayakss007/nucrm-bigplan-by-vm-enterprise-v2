/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm, requireModule } from '@/lib/auth/middleware';
import { checkLimit } from '@/lib/usage/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createAutomationSchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { automations, automationRuns, users } from '@/drizzle/schema';
import { eq, and, sql, desc, isNull } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'automations.view');
    if (deny) return deny;

    const modErr = await requireModule(ctx, 'automation-pro');
    if (modErr) return modErr;
    
    // Subquery for run counts
    const runCounts = db.select({
      automationId: automationRuns.automationId,
      successCount: sql<number>`count(*) FILTER (WHERE status = 'success')::int`.as('success_count'),
      failCount: sql<number>`count(*) FILTER (WHERE status = 'failed')::int`.as('fail_count')
    })
    .from(automationRuns)
    .groupBy(automationRuns.automationId)
    .as('runs');

    // Paginated: an unbounded list joined against a full-table GROUP BY
    // over automation_runs previously scanned everything per request.
    const params = req.nextUrl.searchParams;
    const limit = Math.min(Math.max(parseInt(params.get('limit') || '50', 10) || 50, 1), 200);
    const page = Math.max(parseInt(params.get('page') || '1', 10) || 1, 1);
    const offset = (page - 1) * limit;

    const data = await db.select({
      id: automations.id,
      name: automations.name,
      description: automations.description,
      isActive: automations.isActive,
      triggerType: automations.triggerType,
      triggerConfig: automations.triggerConfig,
      actions: automations.actions,
      conditions: automations.conditions,
      runCount: automations.runCount,
      lastRunAt: automations.lastRunAt,
      lastError: automations.lastError,
      createdAt: automations.createdAt,
      createdBy: automations.createdBy,
      createdByName: users.fullName,
      successCount: sql<number>`COALESCE(${runCounts.successCount}, 0)`,
      failCount: sql<number>`COALESCE(${runCounts.failCount}, 0)`,
      totalCount: sql<number>`COUNT(*) OVER()::int`,
    })
    .from(automations)
    .leftJoin(users, eq(users.id, automations.createdBy))
    .leftJoin(runCounts, eq(runCounts.automationId, automations.id))
    .where(and(eq(automations.tenantId, ctx.tenantId), isNull(automations.deletedAt)))
    .orderBy(desc(automations.createdAt))
    .limit(limit)
    .offset(offset);

    // Keep camelCase for existing clients while matching this page's legacy
    // snake_case contract. Without these aliases every custom row renders
    // inactive with no trigger and no run history.
    const serialized = data.map(row => ({
      ...row,
      trigger_type: row.triggerType,
      is_active: row.isActive,
      last_run_at: row.lastRunAt,
      last_error: row.lastError ?? null,
      success_count: row.successCount,
      fail_count: row.failCount,
    }));

    return NextResponse.json({ data: serialized, meta: { page, limit, total: data[0]?.totalCount ?? 0 } });
 
 
  } catch (err) {
    await logError({ error: err, context: 'automations GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await rateLimitMutating(req, 'automations', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const modErr = await requireModule(ctx, 'automation-pro');
    if (modErr) return modErr;

    const deny = requirePerm(ctx, 'automations.manage');
    if (deny) return deny;

    const overLimit = await checkLimit(ctx, 'automations');
    if (overLimit) return overLimit;

    const rawBody = await readJsonBody(req);
    const validated = validateBody(createAutomationSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // #2891: the trigger used to be read off the raw body here, outside the schema that
    // supposedly guarded it, because the schema called the field `event` while the column and
    // every client called it `trigger_type`. The raw read is gone: what reaches the column is
    // the value `validateBody` just approved, `trigger_config` included, so a non-object
    // trigger config is a 400 here instead of a document for the jsonb CHECK to choke on.
    const [newAutomation] = await db.insert(automations)
      .values({
        tenantId: ctx.tenantId,
        name: v.name,
        description: v.description?.trim() || null,
        triggerType: v.trigger_type,
        triggerConfig: v.trigger_config,
        actions: v.actions,
        conditions: v.conditions || [],
        isActive: v.is_active,
        createdBy: ctx.userId,
      })
      .returning();

    const { tenantId: _tenantId, ...safeAutomation } = (newAutomation ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeAutomation }, { status: 201 });
 
 
  } catch (err) {
    await logError({ error: err, context: 'automations POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
