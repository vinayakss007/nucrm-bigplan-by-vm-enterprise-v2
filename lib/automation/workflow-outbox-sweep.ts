/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The outbox sweep (#5304): delivers workflow sends whose run stopped between
 * the commit that queued them and their delivery (crash, deploy, timeout).
 *
 * Runs from the resume-workflow-waits cron, one tenant at a time under that
 * tenant's RLS context (`workflow_action_outbox` is FORCE RLS). Each row is
 * claimed with the same pending -> sending UPDATE ... RETURNING the in-process
 * path uses, so overlapping sweeps, or a sweep and a slow in-process delivery,
 * send each row at most once.
 */
import { db } from '@/drizzle/db';
import { workflowActionOutbox } from '@/drizzle/schema';
import { and, eq, lt } from 'drizzle-orm';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { withTenantContext } from '@/lib/db/rls';
import { deliverClaimedAction } from './workflow-action-node';
import {
  OUTBOX_STUCK_SENDING_MS,
  OUTBOX_SWEEP_AFTER_MS,
  claimOutboxRow,
  finaliseIfDrained,
} from './workflow-outbox';

/** Rows taken per tenant per tick; the rest wait for the next tick. */
export const OUTBOX_SWEEP_BATCH = 200;

export interface OutboxSweep {
  /** Rows this sweep claimed and sent. */
  sent: number;
  /** Rows this sweep claimed whose send failed. */
  failed: number;
  /** Rows another delivery claimed first (not sent here). */
  lostClaims: number;
  /** Rows stuck in 'sending' past OUTBOX_STUCK_SENDING_MS, failed without a resend. */
  stuck: number;
  /** Runs whose final status this sweep wrote. */
  finalised: number;
}

export function emptyOutboxSweep(): OutboxSweep {
  return { sent: 0, failed: 0, lostClaims: 0, stuck: 0, finalised: 0 };
}

/**
 * Deliver one tenant's stale outbox rows; adds its counts to `result`. Each
 * statement runs in a withTenantContext transaction for `tenantId`, and no
 * transaction is open while a send is in flight.
 */
export async function sweepTenantOutbox(tenantId: string, userId: string, now: Date, result: OutboxSweep): Promise<void> {
  const runs = new Set<string>();

  // A worker that died mid-send leaves the row 'sending'. Whether the provider
  // took it is unknown, so it is failed, never resent (at most once). The sweep
  // takes over its outcome, so it counts toward the run's status.
  const stuck = await withTenantContext(tenantId, userId, (tx) => tx.update(workflowActionOutbox)
    .set({
      status: 'failed',
      claimedBy: 'sweep',
      error: 'delivery outcome unknown: the worker stopped while sending',
      completedAt: now,
    })
    .where(and(
      eq(workflowActionOutbox.status, 'sending'),
      lt(workflowActionOutbox.claimedAt, new Date(now.getTime() - OUTBOX_STUCK_SENDING_MS)),
    ))
    .returning({ executionId: workflowActionOutbox.executionId }));
  result.stuck += stuck.length;
  for (const row of stuck) runs.add(row.executionId);

  const due = await withTenantContext(tenantId, userId, (tx) => tx.select({ id: workflowActionOutbox.id })
    .from(workflowActionOutbox)
    .where(and(
      eq(workflowActionOutbox.status, 'pending'),
      lt(workflowActionOutbox.createdAt, new Date(now.getTime() - OUTBOX_SWEEP_AFTER_MS)),
    ))
    .orderBy(workflowActionOutbox.createdAt)
    .limit(OUTBOX_SWEEP_BATCH));

  for (const { id } of due) {
    const row = await claimOutboxRow(tenantId, id, 'sweep');
    if (!row) {
      result.lostClaims++;
      continue;
    }
    // The action-log writes go through the sweep's pinned connection, which
    // sweepTenants has set to this tenant.
    const error = await deliverClaimedAction(db, { ...row, outboxId: row.id });
    if (error === null) result.sent++;
    else result.failed++;
    runs.add(row.executionId);
  }

  for (const executionId of runs) {
    if (await finaliseIfDrained(tenantId, executionId)) result.finalised++;
  }
}

/** Sweep every tenant's outbox (#5304); see sweepTenantOutbox. */
export async function deliverStaleWorkflowOutbox(now = new Date()): Promise<OutboxSweep & {
  tenantsVisited: number;
  tenantsSkipped: number;
  tenantsFailed: number;
}> {
  const result = emptyOutboxSweep();
  const sweep = await sweepTenants('cron/resume-workflow-waits:outbox', (tenantId, userId) =>
    sweepTenantOutbox(tenantId, userId, now, result));
  return {
    ...result,
    tenantsVisited: sweep.visited,
    tenantsSkipped: sweep.skipped.length,
    tenantsFailed: sweep.failed.length,
  };
}
