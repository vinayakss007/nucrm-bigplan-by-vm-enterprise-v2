/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Runs scheduled workflows (#4754).
 *
 * `workflows.trigger_type` admits `schedule`, the builder can store the kind,
 * and a prebuilt workflow even carries `0 9 * * *` — but nothing ever executed
 * them. This sweep is the missing consumer: for every active schedule workflow
 * it finds the latest cron occurrence in the window and executes the existing
 * engine once per occurrence.
 *
 * Why the sweep pins a tenant per iteration: `workflows` and
 * `workflow_executions` are FORCE-RLS with a plain tenant_isolation policy, so
 * an unscoped cron read sees nothing and reports a clean run over zero work
 * (see lib/cron/tenant-scope.ts).
 *
 * Dedupe is a claim, not a read. Reading `workflow_executions` and then running
 * was two steps, so two sweeps that both read before either wrote ran the same
 * occurrence twice. Each occurrence is now claimed with
 * INSERT ... ON CONFLICT DO NOTHING RETURNING on
 * `scheduled_workflow_occurrences (workflow_id, scheduled_for)` (0163) before
 * executing, and only the sweep that got a row back runs it. `scheduled_for` is
 * the cron tick from latestCronMatch (UTC minute, seconds zero), so every sweep
 * that sees the occurrence computes the same key. The `workflow_executions`
 * read stays as a cheap pre-check and covers occurrences that ran before 0163.
 * A claimed occurrence whose run throws is not retried: the claim records that
 * the tick was taken, and the executor records the failed run.
 */
import { and, eq, gte, isNull } from 'drizzle-orm';
import { db } from '@/drizzle/db';
import { scheduledWorkflowOccurrences, workflowExecutions, workflows } from '@/drizzle/schema';
import { logError } from '@/lib/errors-server';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { withTenantContext } from '@/lib/db/rls';
import { latestCronMatch, readScheduleCron } from './cron-match';
import { executeWorkflow } from './workflow-executor';

/** How far back an occurrence can be and still count as "this tick". */
export const SCHEDULED_WORKFLOW_WINDOW_MS = 5 * 60_000;

export interface ScheduledWorkflowRunResult {
  tenantsVisited: number;
  tenantsSkipped: number;
  tenantsFailed: number;
  due: number;
  ran: number;
  alreadyRan: number;
  failed: number;
}

/**
 * Claim one occurrence. True only for the single caller whose insert won; a
 * concurrent or repeated sweep for the same (workflow, tick) gets false. The
 * insert binds its own tenant context so the claim does not depend on the
 * sweep's session pin.
 */
export async function claimOccurrence(
  tenantId: string,
  userId: string,
  workflowId: string,
  scheduledFor: Date,
): Promise<boolean> {
  const rows = await withTenantContext(tenantId, userId, (tx) => tx
    .insert(scheduledWorkflowOccurrences)
    .values({ tenantId, workflowId, scheduledFor })
    .onConflictDoNothing({
      target: [scheduledWorkflowOccurrences.workflowId, scheduledWorkflowOccurrences.scheduledFor],
    })
    .returning({ id: scheduledWorkflowOccurrences.id }));
  return rows.length > 0;
}

export async function runDueScheduledWorkflows(now = new Date()): Promise<ScheduledWorkflowRunResult> {
  const windowStart = new Date(now.getTime() - SCHEDULED_WORKFLOW_WINDOW_MS);
  const result: ScheduledWorkflowRunResult = {
    tenantsVisited: 0,
    tenantsSkipped: 0,
    tenantsFailed: 0,
    due: 0,
    ran: 0,
    alreadyRan: 0,
    failed: 0,
  };

  const sweep = await sweepTenants('cron/run-scheduled-workflows', async (tenantId, userId) => {
    const scheduled = await db
      .select({ id: workflows.id, triggerConfig: workflows.triggerConfig, createdBy: workflows.createdBy })
      .from(workflows)
      .where(and(
        eq(workflows.tenantId, tenantId),
        eq(workflows.triggerType, 'schedule'),
        eq(workflows.status, 'active'),
        eq(workflows.isActive, true),
        isNull(workflows.deletedAt),
      ));

    for (const workflow of scheduled) {
      const cron = readScheduleCron(workflow.triggerConfig);
      if (!cron) continue;
      const dueAt = latestCronMatch(cron, windowStart, now);
      if (!dueAt) continue;
      result.due++;

      const [previous] = await db
        .select({ id: workflowExecutions.id })
        .from(workflowExecutions)
        .where(and(
          eq(workflowExecutions.workflowId, workflow.id),
          gte(workflowExecutions.startedAt, dueAt),
        ))
        .limit(1);
      if (previous) {
        result.alreadyRan++;
        continue;
      }

      const claimed = await claimOccurrence(tenantId, userId, workflow.id, dueAt);
      if (!claimed) {
        result.alreadyRan++;
        continue;
      }

      try {
        await executeWorkflow({
          tenantId,
          userId: workflow.createdBy ?? userId,
          workflowId: workflow.id,
          inputData: { scheduledAt: dueAt.toISOString(), cron },
        });
        result.ran++;
      } catch (err) {
        result.failed++;
        void logError({ error: err, context: `automation/scheduled-workflow ${workflow.id}`, tenantId });
      }
    }
  });

  result.tenantsVisited = sweep.visited;
  result.tenantsSkipped = sweep.skipped.length;
  result.tenantsFailed = sweep.failed.length;
  return result;
}
