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
 *
 * #5377: rules-engine sends (rows with `automation_run_id`, 0167) are claimed
 * the same way, sent by deliverClaimedRuleSend, and their run's final status
 * is written by finaliseRuleRunIfDrained.
 *
 * Every statement here also filters on `tenant_id` (not only through RLS): on
 * a connection that bypasses RLS, tenant X's pass claimed tenant Y's rows and
 * finalised Y's run under X's id, which matched nothing, so the run never left
 * 'running' (the CI flake of the #5377 live test).
 *
 * #5341: the same per-tenant pass purges 'sent' and 'failed' rows older than
 * WORKFLOW_OUTBOX_RETENTION_DAYS (default 30), in batches of
 * OUTBOX_PURGE_BATCH, at most once an hour (claimOutboxPurgeSlot).
 */
import { db } from '@/drizzle/db';
import { workflowActionOutbox } from '@/drizzle/schema';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { acquireLock } from '@/lib/cache';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { withTenantContext } from '@/lib/db/rls';
import { deliverClaimedAction } from './workflow-action-node';
import { deliverClaimedRuleSend } from './rule-sends';
import {
  OUTBOX_STUCK_SENDING_MS,
  OUTBOX_SWEEP_AFTER_MS,
  claimOutboxRow,
  finaliseIfDrained,
  finaliseRuleRunIfDrained,
} from './workflow-outbox';

/** Rows taken per tenant per tick; the rest wait for the next tick. */
export const OUTBOX_SWEEP_BATCH = 200;

/** Rows deleted per purge statement (#5341). */
export const OUTBOX_PURGE_BATCH = 1000;
/** Purge statements per tenant per run; a larger backlog continues next hour. */
export const OUTBOX_PURGE_MAX_BATCHES = 50;
/** Default retention for 'sent' and 'failed' rows, in days. */
export const OUTBOX_RETENTION_DAYS_DEFAULT = 30;
/** The purge runs at most once per this many seconds, across all instances. */
export const OUTBOX_PURGE_EVERY_SECONDS = 60 * 60;
export const OUTBOX_PURGE_LOCK_KEY = 'cron:resume-workflow-waits:outbox-purge';

/** WORKFLOW_OUTBOX_RETENTION_DAYS as a whole number of days >= 1, else the default. */
export function outboxRetentionDays(raw = process.env['WORKFLOW_OUTBOX_RETENTION_DAYS']): number {
  const days = Number(raw);
  return raw && Number.isInteger(days) && days >= 1 ? days : OUTBOX_RETENTION_DAYS_DEFAULT;
}

/**
 * Take the hourly purge slot. The Redis key is never released, so its TTL is
 * the spacing: one purge per hour however many ticks or instances run. When
 * the lock store cannot be consulted the purge is skipped (it is only
 * housekeeping); the deliveries still run.
 */
export async function claimOutboxPurgeSlot(): Promise<boolean> {
  const lock = await acquireLock(OUTBOX_PURGE_LOCK_KEY, OUTBOX_PURGE_EVERY_SECONDS);
  return lock.acquired;
}

/**
 * Delete one tenant's 'sent' and 'failed' rows created before `before`, in
 * batches of OUTBOX_PURGE_BATCH, each its own short tenant transaction. Rows a
 * concurrent purge has locked are skipped (SKIP LOCKED), so two purges split
 * the work instead of waiting on or erroring against each other. 'pending' and
 * 'sending' rows are never touched. Returns the number of rows deleted.
 */
export async function purgeTenantOutbox(tenantId: string, userId: string, before: Date): Promise<number> {
  let purged = 0;
  for (let batch = 0; batch < OUTBOX_PURGE_MAX_BATCHES; batch++) {
    const deleted = await withTenantContext(tenantId, userId, (tx) => tx.delete(workflowActionOutbox)
      .where(inArray(
        workflowActionOutbox.id,
        tx.select({ id: workflowActionOutbox.id })
          .from(workflowActionOutbox)
          .where(and(
            eq(workflowActionOutbox.tenantId, tenantId),
            inArray(workflowActionOutbox.status, ['sent', 'failed']),
            lt(workflowActionOutbox.createdAt, before),
          ))
          .limit(OUTBOX_PURGE_BATCH)
          .for('update', { skipLocked: true }),
      ))
      .returning({ id: workflowActionOutbox.id }));
    purged += deleted.length;
    if (deleted.length < OUTBOX_PURGE_BATCH) break;
  }
  return purged;
}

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
  /** Old 'sent'/'failed' rows deleted by the retention purge (#5341). */
  purged: number;
}

export function emptyOutboxSweep(): OutboxSweep {
  return { sent: 0, failed: 0, lostClaims: 0, stuck: 0, finalised: 0, purged: 0 };
}

/**
 * Deliver one tenant's stale outbox rows; adds its counts to `result`. Each
 * statement runs in a withTenantContext transaction for `tenantId`, and no
 * transaction is open while a send is in flight. With `purgeBefore` set, it
 * then purges the tenant's finished rows created before it (#5341).
 */
export async function sweepTenantOutbox(
  tenantId: string,
  userId: string,
  now: Date,
  result: OutboxSweep,
  purgeBefore: Date | null = null,
): Promise<void> {
  const runs = new Set<string>();
  const ruleRuns = new Set<string>();
  const track = (row: { executionId: string | null; automationRunId: string | null }) => {
    if (row.executionId) runs.add(row.executionId);
    else if (row.automationRunId) ruleRuns.add(row.automationRunId);
  };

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
      eq(workflowActionOutbox.tenantId, tenantId),
      eq(workflowActionOutbox.status, 'sending'),
      lt(workflowActionOutbox.claimedAt, new Date(now.getTime() - OUTBOX_STUCK_SENDING_MS)),
    ))
    .returning({ executionId: workflowActionOutbox.executionId, automationRunId: workflowActionOutbox.automationRunId }));
  result.stuck += stuck.length;
  for (const row of stuck) track(row);

  const due = await withTenantContext(tenantId, userId, (tx) => tx.select({ id: workflowActionOutbox.id })
    .from(workflowActionOutbox)
    .where(and(
      eq(workflowActionOutbox.tenantId, tenantId),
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
    let error: string | null;
    if (row.executionId) {
      // The action-log writes go through the sweep's pinned connection, which
      // sweepTenants has set to this tenant.
      error = await deliverClaimedAction(db, { ...row, executionId: row.executionId, outboxId: row.id });
    } else {
      // A rules-engine send (#5377); its outcome is on the row, read at finalise.
      error = await deliverClaimedRuleSend(row);
    }
    if (error === null) result.sent++;
    else result.failed++;
    track(row);
  }

  for (const executionId of runs) {
    if (await finaliseIfDrained(tenantId, executionId)) result.finalised++;
  }
  for (const automationRunId of ruleRuns) {
    if (await finaliseRuleRunIfDrained(tenantId, automationRunId)) result.finalised++;
  }

  if (purgeBefore) result.purged += await purgeTenantOutbox(tenantId, userId, purgeBefore);
}

/**
 * Sweep every tenant's outbox (#5304); see sweepTenantOutbox. Once an hour
 * (claimOutboxPurgeSlot) the pass also purges rows past the retention window.
 */
export async function deliverStaleWorkflowOutbox(now = new Date()): Promise<OutboxSweep & {
  purgeRan: boolean;
  tenantsVisited: number;
  tenantsSkipped: number;
  tenantsFailed: number;
}> {
  const result = emptyOutboxSweep();
  const purgeRan = await claimOutboxPurgeSlot();
  const purgeBefore = purgeRan ? new Date(now.getTime() - outboxRetentionDays() * 86_400_000) : null;
  const sweep = await sweepTenants('cron/resume-workflow-waits:outbox', (tenantId, userId) =>
    sweepTenantOutbox(tenantId, userId, now, result, purgeBefore));
  return {
    ...result,
    purgeRan,
    tenantsVisited: sweep.visited,
    tenantsSkipped: sweep.skipped.length,
    tenantsFailed: sweep.failed.length,
  };
}
