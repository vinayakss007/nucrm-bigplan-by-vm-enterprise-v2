/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Approval steps in the workflow engine (#4757).
 *
 * An `approval` node is a durable wait with a decision: executing it creates an
 * `approval_requests` row addressed to the workflow execution and suspends the
 * run through the #4755 mechanism (WorkflowSuspended + metadata.wait). The
 * existing decision routes call releaseWorkflowApprovalDecision(), which makes
 * the wait due and copies the decision into the wait context; the resume cron
 * then follows the node's `approved` / `rejected` edge.
 *
 * The request reuses the approval inbox and chain machinery: entity_type
 * `workflow_execution`, entity_id = execution id, steps from the configured
 * approver role. A specific approver user is recorded in pending_data because
 * the chain steps only model roles.
 */
import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { db } from '@/drizzle/db';
import {
  approvalRequests,
  workflowExecutionLogs,
  workflowExecutions,
} from '@/drizzle/schema';
import { logError } from '@/lib/errors-server';
import { requestApproval } from '@/lib/rbac/approval-workflows';
import { readWaitState, WorkflowSuspended } from './workflow-wait';

/** approval_requests.entity_type for an approval that gates a workflow run. */
export const WORKFLOW_APPROVAL_ENTITY_TYPE = 'workflow_execution';

/**
 * The wait is rescheduled to "now" when the approval is decided, so until then
 * it must look far from due even though the run may wait for a long time.
 * A year is the timeout: an undecided request fails the run when it is reached.
 */
export const APPROVAL_WAIT_TIMEOUT_MS = 365 * 24 * 60 * 60 * 1000;

export type ApprovalDecision = 'approved' | 'rejected';

/** The part of a wait context that links a suspended run to its request. */
export interface ApprovalWaitCtx {
  requestId: string;
  decision?: ApprovalDecision;
  decidedBy?: string;
  reason?: string | null;
  decidedAt?: string;
}

/** Read the approval link out of a wait's saved ctx (tolerates older waits). */
export function readApprovalWaitCtx(ctx: Record<string, unknown>): ApprovalWaitCtx | null {
  const raw = ctx['approval'];
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  if (typeof a['requestId'] !== 'string') return null;
  const decision =
    a['decision'] === 'approved' || a['decision'] === 'rejected' ? a['decision'] : undefined;
  return {
    requestId: a['requestId'],
    decision,
    decidedBy: typeof a['decidedBy'] === 'string' ? a['decidedBy'] : undefined,
    reason: typeof a['reason'] === 'string' ? a['reason'] : null,
    decidedAt: typeof a['decidedAt'] === 'string' ? a['decidedAt'] : undefined,
  };
}

/** The edge handle a resumed approval follows, or null before a decision. */
export function approvalBranchHandle(ctx: Record<string, unknown>): ApprovalDecision | null {
  return readApprovalWaitCtx(ctx)?.decision ?? null;
}

export interface CreateWorkflowApprovalInput {
  tenantId: string;
  executionId: string;
  nodeId: string;
  title: string;
  approverRole?: string;
  approverUser?: string;
  requestedBy?: string | null;
}

/**
 * Insert the pending approval for a suspended run. Called inside the
 * execution transaction so a rollback cannot leave an orphan request behind.
 */
export async function createWorkflowApproval(
  dbOrTx: NodePgDatabase | typeof db,
  input: CreateWorkflowApprovalInput,
): Promise<{ requestId: string; resumeAt: string }> {
  const approval = await requestApproval(
    input.tenantId,
    WORKFLOW_APPROVAL_ENTITY_TYPE,
    input.executionId,
    `workflow:${input.nodeId}`,
    input.requestedBy ?? null,
    input.approverRole ? [input.approverRole] : [],
    {
      kind: 'workflow_approval',
      title: input.title,
      nodeId: input.nodeId,
      ...(input.approverUser ? { approverUser: input.approverUser } : {}),
    },
    dbOrTx,
  );

  return {
    requestId: approval.id,
    resumeAt: new Date(Date.now() + APPROVAL_WAIT_TIMEOUT_MS).toISOString(),
  };
}

export interface SuspendForApprovalInput {
  executionId: string;
  tenantId: string;
  nodeId: string;
  userId?: string;
  data: Record<string, unknown>;
  ctx: Record<string, unknown>;
  visited: string[];
  actionFailures: string[];
  dryRun?: boolean;
}

/**
 * Run an `approval` node: log it, create the request, and return the suspension
 * to throw (null on a dry run, which only logs what would happen).
 */
export async function suspendForApproval(
  dbOrTx: NodePgDatabase | typeof db,
  input: SuspendForApprovalInput,
): Promise<WorkflowSuspended | null> {
  const title =
    typeof input.data['title'] === 'string' && input.data['title'].trim()
      ? input.data['title'].trim()
      : 'Approval required';
  const approverRole =
    typeof input.data['approverRole'] === 'string' ? input.data['approverRole'].trim() : '';
  const approverUser =
    typeof input.data['approverUser'] === 'string' ? input.data['approverUser'].trim() : '';

  const log = (message: string) =>
    dbOrTx.insert(workflowExecutionLogs).values({
      workflowExecutionId: input.executionId,
      tenantId: input.tenantId,
      message,
      level: 'info',
      stepName: 'approval',
    });

  if (input.dryRun) {
    await log(`[dry-run] would request approval: ${title}`);
    return null;
  }

  const approval = await createWorkflowApproval(dbOrTx, {
    tenantId: input.tenantId,
    executionId: input.executionId,
    nodeId: input.nodeId,
    title,
    ...(approverRole ? { approverRole } : {}),
    ...(approverUser ? { approverUser } : {}),
    requestedBy: input.userId ?? null,
  });

  await log(`Approval step: request ${approval.requestId} created for "${title}"`);

  return new WorkflowSuspended({
    nodeId: input.nodeId,
    resumeAt: approval.resumeAt,
    userId: input.userId,
    visited: input.visited,
    ctx: { ...input.ctx, approval: { requestId: approval.requestId } },
    actionFailures: input.actionFailures,
  });
}

/** The fields of a decided approval request this release needs. */
export interface DecidedApproval {
  id: string;
  tenantId: string;
  entityType: string;
  status: string;
  reason?: string | null;
}

/**
 * Make a suspended run due again once its approval is finally decided.
 *
 * Locked FOR UPDATE like the resume path, so a decision and a resume cannot
 * interleave: if the resume already consumed the wait, this is a no-op. The
 * request id must still match the wait's context, so an old decision can never
 * release a newer approval on the same execution. Never throws: a decision that
 * was recorded must not fail because the follow-up could not be scheduled.
 */
export async function releaseWorkflowApprovalDecision(
  request: DecidedApproval,
  decidedBy: string,
): Promise<boolean> {
  if (request.entityType !== WORKFLOW_APPROVAL_ENTITY_TYPE) return false;
  if (request.status !== 'approved' && request.status !== 'rejected') return false;
  const decision: ApprovalDecision = request.status;

  try {
    return await db.transaction(async (tx) => {
      const [approval] = await tx
        .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
        .from(approvalRequests)
        .where(and(
          eq(approvalRequests.id, request.id),
          eq(approvalRequests.tenantId, request.tenantId),
          eq(approvalRequests.entityType, WORKFLOW_APPROVAL_ENTITY_TYPE),
        ))
        .limit(1);
      if (!approval) return false;

      const [execution] = await tx
        .select()
        .from(workflowExecutions)
        .where(and(
          eq(workflowExecutions.id, approval.entityId),
          eq(workflowExecutions.tenantId, request.tenantId),
        ))
        .for('update')
        .limit(1);
      if (!execution) return false;

      const wait = readWaitState(execution.metadata);
      const approvalCtx = wait ? readApprovalWaitCtx(wait.ctx) : null;
      if (!wait || !approvalCtx || approvalCtx.requestId !== request.id) return false;

      const decidedAt = new Date().toISOString();
      const nextCtx: Record<string, unknown> = {
        ...wait.ctx,
        approval: {
          ...approvalCtx,
          decision,
          decidedBy,
          reason: request.reason ?? null,
          decidedAt,
        },
      };

      await tx
        .update(workflowExecutions)
        .set({ metadata: { wait: { ...wait, resumeAt: decidedAt, ctx: nextCtx } } })
        .where(and(
          eq(workflowExecutions.id, execution.id),
          eq(workflowExecutions.tenantId, request.tenantId),
        ));

      await tx.insert(workflowExecutionLogs).values({
        workflowExecutionId: execution.id,
        tenantId: request.tenantId,
        message: `Approval ${decision} by ${decidedBy}${request.reason ? `: ${request.reason}` : ''}`,
        level: decision === 'rejected' ? 'warn' : 'info',
        stepName: 'approval',
      });

      return true;
    });
  } catch (err) {
    void logError({ error: err, context: 'workflow-approval/release-decision' });
    return false;
  }
}
