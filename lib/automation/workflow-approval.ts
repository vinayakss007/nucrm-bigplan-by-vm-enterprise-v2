/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Approval steps for the workflow executor (#4757).
 *
 * This reuses the RBAC approval inbox instead of growing a second approval
 * system: a step files a request through `requestApproval`, the run suspends
 * exactly like a durable wait (#4755), and the decision resumes it through the
 * same locked resume path. The request names the run as its entity, so the
 * approvals inbox can show which workflow is waiting.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { db } from '@/drizzle/db';
import { approvalRequests, workflowExecutionLogs } from '@/drizzle/schema';
import { and, eq } from 'drizzle-orm';
import { requestApproval } from '@/lib/rbac/approval-workflows';
import { updateExecution } from './workflow-execution-status';
import { WorkflowSuspended, type WaitResumeState } from './workflow-wait';

/** Entity type an approval step files its request under (the run it pauses). */
export const WORKFLOW_APPROVAL_ENTITY = 'workflow_execution';

/** `approver_roles` (array or comma-separated string) → ordered chain slugs. */
export function approvalChainRoles(data: Record<string, unknown>): string[] {
  const raw = data['approver_roles'] ?? data['approver_role'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  return list
    .filter((role): role is string => typeof role === 'string')
    .map((role) => role.trim())
    .filter(Boolean);
}

export interface ApprovalNodeContext {
  dbOrTx: NodePgDatabase | typeof db;
  data: Record<string, unknown>;
  executionId: string;
  tenantId: string;
  userId?: string;
  ctx: Record<string, unknown>;
  nodeId: string;
  visited: Set<string>;
  actionFailures: string[];
  dryRun: boolean;
}

/**
 * File the approval request and suspend the run. A dry run records only the
 * intent. The request is written on the run's transaction so the pause and the
 * request commit together.
 */
export async function executeApprovalNode(n: ApprovalNodeContext): Promise<void> {
  const { dbOrTx, data, executionId, tenantId, userId, ctx, nodeId, visited, actionFailures, dryRun } = n;
  const log = (message: string) => dbOrTx.insert(workflowExecutionLogs).values({
    workflowExecutionId: executionId, tenantId, message, level: 'info', stepName: 'approval',
  });

  if (dryRun) {
    await log('[dry-run] would request approval and pause the run');
    return;
  }

  const request = await requestApproval(
    tenantId,
    WORKFLOW_APPROVAL_ENTITY,
    executionId,
    `workflow:${String(ctx.workflow_id ?? 'unknown')}`,
    userId ?? null,
    approvalChainRoles(data),
    undefined,
    dbOrTx,
  );
  await log(`Approval step: request ${request.id} is awaiting a decision`);

  const state: WaitResumeState = {
    nodeId,
    // The resume sweep selects on resumeAt, so it is due immediately; the
    // approval's own status is what decides whether the run may continue.
    resumeAt: new Date().toISOString(),
    approvalRequestId: request.id,
    userId,
    visited: [...visited],
    ctx,
    actionFailures,
  };
  throw new WorkflowSuspended(state);
}

export interface ApprovalDecision {
  status: string;
  reason: string | null;
}

/** The decision on a request, read inside the resume transaction. */
export async function readApprovalDecision(
  tx: NodePgDatabase | typeof db,
  approvalRequestId: string,
  tenantId: string,
): Promise<ApprovalDecision | undefined> {
  const [approval] = await tx
    .select({ status: approvalRequests.status, reason: approvalRequests.reason })
    .from(approvalRequests)
    .where(and(
      eq(approvalRequests.id, approvalRequestId),
      eq(approvalRequests.tenantId, tenantId),
    ))
    .limit(1);
  return approval;
}

/**
 * Stop the run on a rejected (or vanished) request: the reason lands in the run
 * log and in the execution's error message, which the runs page shows.
 */
export async function failRejectedApproval(
  tx: NodePgDatabase | typeof db,
  executionId: string,
  tenantId: string,
  approvalRequestId: string,
  approval: ApprovalDecision | undefined,
  ctx: Record<string, unknown>,
): Promise<void> {
  const why = approval
    ? `Approval rejected${approval.reason ? `: ${approval.reason}` : ''}`
    : `Approval request ${approvalRequestId} no longer exists`;
  await tx.insert(workflowExecutionLogs).values({
    workflowExecutionId: executionId,
    tenantId,
    message: why,
    level: 'warn',
    stepName: 'approval',
  });
  await updateExecution(tx, executionId, 'failed', ctx, why.slice(0, 500));
}
