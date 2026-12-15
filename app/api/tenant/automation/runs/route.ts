/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/tenant/automation/runs (#4737)
 *
 * The tenant's run history across both engines. Each source is one tenant-scoped
 * read of the table its engine already writes; lib/automation/runs.ts merges and
 * paginates them. Read-only.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { automationRuns, automations, workflowExecutions, workflows } from '@/drizzle/schema';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { parseLimitOffset } from '@/lib/api/query-params';
import { withApiRoute } from '@/lib/api/with-api-route';
import { mergeRuns, type RunEntry } from '@/lib/automation/runs';

/** Rows read per source; enough to answer the requested page. */
const MAX_ROWS_PER_SOURCE = 500;

const iso = (value: Date | null | undefined): string | null => (value ? value.toISOString() : null);

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'automations.view');
    if (deny) return deny;

    const { searchParams } = new URL(request.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });
    const perSource = Math.min(offset + limit, MAX_ROWS_PER_SOURCE);

    const [ruleRuns, workflowRuns] = await Promise.all([
      db.select({
        id: automationRuns.id,
        name: automations.name,
        status: automationRuns.status,
        trigger: automationRuns.triggerEvent,
        startedAt: automationRuns.startedAt,
        finishedAt: automationRuns.finishedAt,
        error: automationRuns.errorMessage,
        stepsCompleted: automationRuns.stepsCompleted,
        totalSteps: automationRuns.totalSteps,
      })
        .from(automationRuns)
        .leftJoin(automations, eq(automations.id, automationRuns.automationId))
        .where(and(eq(automationRuns.tenantId, ctx.tenantId), isNull(automationRuns.deletedAt)))
        .orderBy(desc(automationRuns.startedAt))
        .limit(perSource),

      db.select({
        id: workflowExecutions.id,
        name: workflows.name,
        status: workflowExecutions.status,
        trigger: workflows.triggerType,
        startedAt: workflowExecutions.startedAt,
        finishedAt: workflowExecutions.completedAt,
        error: workflowExecutions.errorMessage,
      })
        .from(workflowExecutions)
        .innerJoin(workflows, eq(workflows.id, workflowExecutions.workflowId))
        .where(and(eq(workflowExecutions.tenantId, ctx.tenantId), isNull(workflowExecutions.deletedAt)))
        .orderBy(desc(workflowExecutions.startedAt))
        .limit(perSource),
    ]);

    const entries: RunEntry[] = [
      ...ruleRuns.map((row): RunEntry => ({
        id: row.id,
        source: 'automation',
        name: row.name ?? 'Deleted automation',
        status: row.status,
        trigger: row.trigger,
        startedAt: iso(row.startedAt) ?? '',
        finishedAt: iso(row.finishedAt),
        error: row.error,
        steps: { completed: row.stepsCompleted ?? 0, total: row.totalSteps ?? 0 },
      })),
      ...workflowRuns.map((row): RunEntry => ({
        id: row.id,
        source: 'workflow',
        name: row.name,
        status: row.status,
        trigger: row.trigger,
        startedAt: iso(row.startedAt) ?? '',
        finishedAt: iso(row.finishedAt),
        error: row.error,
      })),
    ];

    return NextResponse.json(mergeRuns(entries, { limit, offset }));
  } catch (err) {
    return apiError(err);
  }
});
