/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * One workflow run: what each step did, and undo (#4737).
 *
 *   GET  /api/tenant/workflows/executions/:id  → the run, its per-action
 *        outcomes and its execution log, tenant-scoped.
 *   POST /api/tenant/workflows/executions/:id  → reverse the run's reversible
 *        actions, newest first. Irreversible actions (a sent email) are
 *        reported, never pretended away.
 *
 * The undo record lives in the existing `workflow_action_logs.result` jsonb, so
 * this needs no new table and no migration.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { workflowActionLogs, workflowExecutionLogs, workflowExecutions, workflows } from '@/drizzle/schema';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { classifyUndo, isUndone, readActionType, undoWorkflowExecution } from '@/lib/automation/workflow-undo';

/** Rows returned per section; a run with more history is still readable, just truncated. */
const MAX_ROWS = 200;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export const GET = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'automations.view');
    if (deny) return deny;

    const { id } = await params;

    const [execution] = await db
      .select({
        id: workflowExecutions.id,
        workflowId: workflowExecutions.workflowId,
        workflowName: workflows.name,
        status: workflowExecutions.status,
        contactId: workflowExecutions.contactId,
        errorMessage: workflowExecutions.errorMessage,
        startedAt: workflowExecutions.startedAt,
        completedAt: workflowExecutions.completedAt,
        metadata: workflowExecutions.metadata,
      })
      .from(workflowExecutions)
      .leftJoin(workflows, eq(workflows.id, workflowExecutions.workflowId))
      .where(and(
        eq(workflowExecutions.id, id),
        eq(workflowExecutions.tenantId, ctx.tenantId),
        isNull(workflowExecutions.deletedAt),
      ))
      .limit(1);

    if (!execution) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Workflow run not found'), { status: 404 });
    }

    const [actionRows, logRows] = await Promise.all([
      db.select({
        id: workflowActionLogs.id,
        status: workflowActionLogs.status,
        errorMessage: workflowActionLogs.errorMessage,
        startedAt: workflowActionLogs.startedAt,
        completedAt: workflowActionLogs.completedAt,
        result: workflowActionLogs.result,
      })
        .from(workflowActionLogs)
        .where(and(
          eq(workflowActionLogs.executionId, id),
          eq(workflowActionLogs.tenantId, ctx.tenantId),
        ))
        .orderBy(asc(workflowActionLogs.startedAt))
        .limit(MAX_ROWS),

      db.select({
        id: workflowExecutionLogs.id,
        message: workflowExecutionLogs.message,
        level: workflowExecutionLogs.level,
        stepName: workflowExecutionLogs.stepName,
        createdAt: workflowExecutionLogs.createdAt,
      })
        .from(workflowExecutionLogs)
        .where(and(
          eq(workflowExecutionLogs.workflowExecutionId, id),
          eq(workflowExecutionLogs.tenantId, ctx.tenantId),
        ))
        .orderBy(asc(workflowExecutionLogs.createdAt))
        .limit(MAX_ROWS),
    ]);

    const meta = asRecord(execution.metadata);
    return NextResponse.json({
      data: {
        execution: {
          id: execution.id,
          workflowId: execution.workflowId,
          workflowName: execution.workflowName,
          status: execution.status,
          contactId: execution.contactId,
          errorMessage: execution.errorMessage,
          startedAt: execution.startedAt,
          completedAt: execution.completedAt,
          undo: asRecord(meta['undo']),
        },
        // `result.data` holds the action config (email bodies, webhook URLs);
        // only the label and the undo classification leave the server.
        actions: actionRows.map((row) => ({
          id: row.id,
          actionType: readActionType(row.result),
          status: row.status,
          errorMessage: row.errorMessage,
          startedAt: row.startedAt,
          completedAt: row.completedAt,
          undo: classifyUndo(row.result),
          undone: isUndone(row.result),
        })),
        logs: logRows,
      },
    });
  } catch (err) {
    await logError({ error: err, context: 'workflow execution GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const limited = await rateLimitMutating(request, 'workflows', 'post');
    if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'automations.manage');
    if (deny) return deny;

    const { id } = await params;

    const outcome = await db.transaction((tx) => undoWorkflowExecution(tx, {
      executionId: id,
      tenantId: ctx.tenantId,
      userId: ctx.userId,
    }));

    if (outcome.refused === 'not_found') {
      return NextResponse.json(apiFail('NOT_FOUND', 'Workflow run not found'), { status: 404 });
    }
    if (outcome.refused === 'running') {
      return NextResponse.json(
        apiFail('CONFLICT', 'This run is still running; undo is available once it finishes'),
        { status: 409 },
      );
    }

    return NextResponse.json({ data: outcome.summary });
  } catch (err) {
    await logError({ error: err, context: 'workflow execution undo', requestMethod: 'POST' });
    return apiError(err);
  }
});
