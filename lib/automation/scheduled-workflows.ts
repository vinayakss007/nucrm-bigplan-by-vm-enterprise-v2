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
 * (see lib/cron/tenant-scope.ts). Dedupe is a read of `workflow_executions` at
 * or after the occurrence minute, which also makes a late or overlapping tick
 * harmless without a new unique index.
 */
import { and, eq, gte, isNull } from 'drizzle-orm';
import { db } from '@/drizzle/db';
import { workflowExecutions, workflows } from '@/drizzle/schema';
import { logError } from '@/lib/errors-server';
import { sweepTenants } from '@/lib/cron/tenant-scope';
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
