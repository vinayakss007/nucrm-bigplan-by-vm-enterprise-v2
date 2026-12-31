/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The durable outbox for a run's deferred sends (#5304, migration 0165).
 *
 * The graph walk queues each external send as a `workflow_action_outbox` row on
 * the transaction that queues it, so the row exists exactly when the segment
 * committed. Delivery (in-process right after the commit, or the
 * resume-workflow-waits sweep for rows still pending after
 * OUTBOX_SWEEP_AFTER_MS) first claims the row:
 *
 *   UPDATE workflow_action_outbox SET status = 'sending' ...
 *   WHERE id = $1 AND status = 'pending' RETURNING ...
 *
 * Only the session that gets the row back sends it, so a send goes out at most
 * once. A row ends 'sent' or 'failed'.
 *
 * A run whose walk is done but whose last sends are still queued stays
 * 'running' with a `finish` marker in its metadata (failures so far, the ids of
 * the final segment's rows, the context). Whoever completes the last row calls
 * finaliseIfDrained, which writes the terminal status under the execution row
 * lock once no row of the run is pending or sending.
 *
 * Delivery-side statements (claim, outcome, finalise, sweep) each open their
 * own short withTenantContext transaction: they run after the walk's commit,
 * never inside it.
 *
 * Each of them also filters on `tenant_id` itself instead of relying on RLS
 * alone. On a connection that bypasses RLS (a superuser or BYPASSRLS role:
 * CI, a self-hosted install on `postgres`, the owner role) the sweep for
 * tenant X otherwise claimed tenant Y's rows, then finalised Y's run under X,
 * which matched no row, so the run stayed 'running' forever.
 *
 * Failures are counted once: the walk's in-memory list holds the failures of
 * rows it delivered itself in earlier segments, and the database supplies the
 * final segment's rows (`id` in the marker) plus every row the sweep delivered
 * (`claimed_by = 'sweep'`), which the walk never saw.
 *
 * #5377 (0167): the rules engine queues its sends here too. Such a row has
 * `automation_run_id` instead of `execution_id` (a CHECK requires exactly one),
 * is claimed and completed by the same functions, and its run's final status is
 * written by finaliseRuleRunIfDrained. See lib/automation/rule-sends.ts.
 */
import type { db } from '@/drizzle/db';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { automationRuns, workflowActionOutbox, workflowExecutions } from '@/drizzle/schema';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { withTenantContext, NO_USER_SENTINEL, type RlsTransaction } from '@/lib/db/rls';
import { updateExecution } from './workflow-execution-status';
import type { UndoRecord } from './workflow-undo';

/**
 * The walk's own transaction. The executor opens it on the run's tenant-bound
 * connection (request or sweep pin), so the queue insert and the finish marker
 * commit or roll back with the segment's other writes.
 */
type WalkTx = RlsTransaction | NodePgDatabase | typeof db;

/** Rows still pending this long after they were queued are delivered by the sweep. */
export const OUTBOX_SWEEP_AFTER_MS = 10 * 60_000;
/** A row left in 'sending' this long (the worker died mid-send) is failed, never resent. */
export const OUTBOX_STUCK_SENDING_MS = 60 * 60_000;

export type OutboxClaimer = 'inline' | 'sweep';

/** What `executeActionNode` writes for one queued send. */
export interface OutboxRowInput {
  tenantId: string;
  executionId: string;
  actionType: string;
  payload: unknown;
  data: Record<string, unknown>;
  undo: UndoRecord;
}

/** A claimed row, as delivery needs it. Exactly one of the two run ids is set (0167). */
export interface ClaimedOutboxRow {
  id: string;
  tenantId: string;
  executionId: string | null;
  automationRunId: string | null;
  actionType: string;
  payload: unknown;
  data: Record<string, unknown>;
  undo: UndoRecord | null;
}

/** Insert one queued send on the walk's transaction; returns the row id. */
export async function queueOutboxRow(tx: RlsTransaction | WalkTx, row: OutboxRowInput): Promise<string> {
  const [inserted] = await tx.insert(workflowActionOutbox).values({
    tenantId: row.tenantId,
    executionId: row.executionId,
    actionType: row.actionType,
    payload: row.payload,
    data: row.data,
    undo: row.undo,
  }).returning({ id: workflowActionOutbox.id });
  if (!inserted) throw new Error('outbox row was not inserted');
  return inserted.id;
}

/**
 * Claim a pending row for delivery. Returns the row only to the one session
 * whose UPDATE moved it from 'pending' to 'sending'; everyone else gets null.
 */
export async function claimOutboxRow(tenantId: string, id: string, by: OutboxClaimer): Promise<ClaimedOutboxRow | null> {
  const [row] = await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) => tx.update(workflowActionOutbox)
    .set({ status: 'sending', claimedBy: by, claimedAt: new Date() })
    .where(and(
      eq(workflowActionOutbox.id, id),
      eq(workflowActionOutbox.tenantId, tenantId),
      eq(workflowActionOutbox.status, 'pending'),
    ))
    .returning({
      id: workflowActionOutbox.id,
      tenantId: workflowActionOutbox.tenantId,
      executionId: workflowActionOutbox.executionId,
      automationRunId: workflowActionOutbox.automationRunId,
      actionType: workflowActionOutbox.actionType,
      payload: workflowActionOutbox.payload,
      data: workflowActionOutbox.data,
      undo: workflowActionOutbox.undo,
    }));
  if (!row) return null;
  return { ...row, data: (row.data ?? {}) as Record<string, unknown>, undo: (row.undo ?? null) as UndoRecord | null };
}

/** Record a claimed row's outcome: 'sent' when `error` is null, else 'failed'. */
export async function completeOutboxRow(tenantId: string, id: string, error: string | null): Promise<void> {
  await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) => tx.update(workflowActionOutbox)
    .set({ status: error === null ? 'sent' : 'failed', error: error?.slice(0, 1000) ?? null, completedAt: new Date() })
    .where(and(
      eq(workflowActionOutbox.id, id),
      eq(workflowActionOutbox.tenantId, tenantId),
      eq(workflowActionOutbox.status, 'sending'),
    )));
}

/** The run's final status message for a list of failures (#3139). */
export function runFailureMessage(failures: string[]): string {
  return `${failures.length} action(s) failed: ${failures.join('; ')}`.slice(0, 500);
}

/**
 * Failures the walk's memory does not hold: rows the sweep delivered, plus the
 * rows named in `finalIds` (the final segment's, delivered after its marker).
 * Read on the caller's transaction (the walk's, or finaliseIfDrained's).
 */
export async function outboxFailures(tx: RlsTransaction | WalkTx, executionId: string, finalIds: string[]): Promise<string[]> {
  const claimedBySweep = eq(workflowActionOutbox.claimedBy, 'sweep');
  const rows = await tx.select({ actionType: workflowActionOutbox.actionType, error: workflowActionOutbox.error })
    .from(workflowActionOutbox)
    .where(and(
      eq(workflowActionOutbox.executionId, executionId),
      eq(workflowActionOutbox.status, 'failed'),
      finalIds.length > 0 ? or(claimedBySweep, inArray(workflowActionOutbox.id, finalIds)) : claimedBySweep,
    ))
    .orderBy(workflowActionOutbox.createdAt);
  return rows.map((r) => `${r.actionType}: ${r.error ?? 'failed'}`);
}

/** Saved on the execution when its walk is done but sends are still queued. */
export interface FinishMarker {
  actionFailures: string[];
  outboxIds: string[];
  ctx: Record<string, unknown>;
}

/** Write the `finish` marker on the segment's transaction (kept beside any other metadata). */
export async function markFinishPending(tx: RlsTransaction | WalkTx, executionId: string, marker: FinishMarker): Promise<void> {
  await tx.update(workflowExecutions)
    .set({ metadata: sql`COALESCE(${workflowExecutions.metadata}, '{}'::jsonb) || jsonb_build_object('finish', ${JSON.stringify(marker)}::jsonb)` })
    .where(eq(workflowExecutions.id, executionId));
}

function readFinishMarker(metadata: unknown): FinishMarker | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const finish = (metadata as Record<string, unknown>)['finish'];
  if (!finish || typeof finish !== 'object') return null;
  const m = finish as Partial<FinishMarker>;
  return {
    actionFailures: Array.isArray(m.actionFailures) ? m.actionFailures.map(String) : [],
    outboxIds: Array.isArray(m.outboxIds) ? m.outboxIds.map(String) : [],
    ctx: m.ctx && typeof m.ctx === 'object' ? m.ctx : {},
  };
}

/**
 * Write a waiting run's terminal status once its last queued send is done.
 * Locks the execution row, so concurrent finishers serialise and only the
 * first one that sees no pending or sending row writes. Returns true if it did.
 */
export async function finaliseIfDrained(tenantId: string, executionId: string): Promise<boolean> {
  // A holder, like the executor's: a transaction() that does not pass the
  // callback's value through must not read as "not finalised".
  const done = { value: false };
  await withTenantContext(tenantId, NO_USER_SENTINEL, async (tx) => {
    const [row] = await tx.select({ metadata: workflowExecutions.metadata })
      .from(workflowExecutions)
      .where(and(
        eq(workflowExecutions.id, executionId),
        eq(workflowExecutions.tenantId, tenantId),
        eq(workflowExecutions.status, 'running'),
      ))
      .for('update')
      .limit(1);
    const marker = readFinishMarker(row?.metadata);
    if (!marker) return;
    const [open] = await tx.select({ id: workflowActionOutbox.id })
      .from(workflowActionOutbox)
      .where(and(
        eq(workflowActionOutbox.executionId, executionId),
        eq(workflowActionOutbox.tenantId, tenantId),
        inArray(workflowActionOutbox.status, ['pending', 'sending']),
      ))
      .limit(1);
    if (open) return;
    const failures = [...marker.actionFailures, ...await outboxFailures(tx, executionId, marker.outboxIds)];
    if (failures.length > 0) {
      await updateExecution(tx, executionId, 'failed', marker.ctx, runFailureMessage(failures));
    } else {
      await updateExecution(tx, executionId, 'completed', marker.ctx);
    }
    await tx.update(workflowExecutions)
      .set({ metadata: sql`${workflowExecutions.metadata} - 'finish'` })
      .where(eq(workflowExecutions.id, executionId));
    done.value = true;
  });
  return done.value;
}

/** What the rules engine writes for one queued send (#5377). */
export interface RuleOutboxRowInput {
  tenantId: string;
  automationRunId: string;
  actionType: string;
  payload: unknown;
}

/**
 * Insert one rule send on the rule's transaction, after its `automation_runs`
 * row (the FK needs it); returns the row id.
 */
export async function queueRuleOutboxRow(tx: RlsTransaction | WalkTx, row: RuleOutboxRowInput): Promise<string> {
  const [inserted] = await tx.insert(workflowActionOutbox).values({
    tenantId: row.tenantId,
    automationRunId: row.automationRunId,
    actionType: row.actionType,
    payload: row.payload,
  }).returning({ id: workflowActionOutbox.id });
  if (!inserted) throw new Error('outbox row was not inserted');
  return inserted.id;
}

/** A rule row's failure as the run's error text; rule sends store theirs already prefixed. */
export function ruleOutboxFailure(actionType: string, error: string | null): string {
  if (!error) return `${actionType}: failed`;
  return error.startsWith(`${actionType}:`) ? error : `${actionType}: ${error}`;
}

/**
 * Write a rule run's terminal status once none of its sends is pending or
 * sending (#5377). The run stays 'running' until then; its `error_message`
 * meanwhile holds the failures of the actions that ran in its transaction.
 * Locks the run row, so concurrent finishers (the in-process delivery and a
 * sweep) serialise and only the first that sees the run drained writes.
 * Returns true if it did.
 */
export async function finaliseRuleRunIfDrained(tenantId: string, automationRunId: string): Promise<boolean> {
  const done = { value: false };
  await withTenantContext(tenantId, NO_USER_SENTINEL, async (tx) => {
    const [run] = await tx.select({ errorMessage: automationRuns.errorMessage })
      .from(automationRuns)
      .where(and(
        eq(automationRuns.id, automationRunId),
        eq(automationRuns.tenantId, tenantId),
        eq(automationRuns.status, 'running'),
      ))
      .for('update')
      .limit(1);
    if (!run) return;
    const [open] = await tx.select({ id: workflowActionOutbox.id })
      .from(workflowActionOutbox)
      .where(and(
        eq(workflowActionOutbox.automationRunId, automationRunId),
        eq(workflowActionOutbox.tenantId, tenantId),
        inArray(workflowActionOutbox.status, ['pending', 'sending']),
      ))
      .limit(1);
    if (open) return;
    const failed = await tx.select({ actionType: workflowActionOutbox.actionType, error: workflowActionOutbox.error })
      .from(workflowActionOutbox)
      .where(and(
        eq(workflowActionOutbox.automationRunId, automationRunId),
        eq(workflowActionOutbox.tenantId, tenantId),
        eq(workflowActionOutbox.status, 'failed'),
      ))
      .orderBy(workflowActionOutbox.createdAt);
    const failures = [
      ...(run.errorMessage ? [run.errorMessage] : []),
      ...failed.map((r) => ruleOutboxFailure(r.actionType, r.error)),
    ];
    await tx.update(automationRuns)
      .set({
        status: failures.length > 0 ? 'failed' : 'success',
        errorMessage: failures.length > 0 ? failures.join('; ') : null,
      })
      .where(and(eq(automationRuns.id, automationRunId), eq(automationRuns.tenantId, tenantId)));
    done.value = true;
  });
  return done.value;
}
