/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Transaction segments for the workflow executor (database audit C1), split out
 * of workflow-executor.ts under the file-size ratchet.
 */
import { db } from '@/drizzle/db';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { workflowExecutions } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { deliverDeferredActions, type DeferredAction } from './workflow-action-node';
import { WorkflowSuspended, type WaitResumeState } from './workflow-wait';
import { updateExecution } from './workflow-execution-status';
import { finaliseIfDrained, markFinishPending, outboxFailures, runFailureMessage } from './workflow-outbox';
import { withConnectionReleased } from '@/lib/db/request-connection';

export interface WorkflowNode {
  id: string;
  type: string;
  data: Record<string, unknown>;
}


/**
 * Everything one run's graph walk carries between transaction segments.
 *
 * A run is walked in segments. Each segment is one DB transaction, and an
 * inline wait ends the segment: the transaction commits, and the wait sleeps
 * with no transaction open (it used to sleep up to 60s inside one, holding the
 * pooled connection and every row lock the run had taken). External sends are
 * queued in `outbox` and delivered only after their segment commits, so a
 * rolled-back segment never leaves a message that was sent without the DB
 * writes that went with it. Each queued send is also an outbox row (#5304),
 * committed with its segment, so a crash after the commit leaves it to the
 * resume-workflow-waits sweep instead of losing it.
 */
export interface WalkState {
  nodes: WorkflowNode[];
  children: Map<string, { target: string; handle?: string }[]>;
  executionId: string;
  tenantId: string;
  userId: string | undefined;
  ctx: Record<string, unknown>;
  visited: Set<string>;
  actionFailures: string[];
  dryRun: boolean;
  /** Nodes still to visit, depth-first: the next one is at the end. */
  stack: string[];
  /** Sends queued by the current segment, delivered after it commits. */
  outbox: DeferredAction[];
  /** The inline wait that ended the last segment. */
  delayMs: number;
  /** The suspension the last segment committed, if it suspended. */
  suspended?: WorkflowSuspended;
}

/**
 * How a segment ended. `unfinished` means the walk is done but queued sends
 * are still to be delivered, so the final status is written after them.
 */
export type SegmentEnd = 'finished' | 'unfinished' | 'inline-wait' | 'suspended' | 'failed';

/**
 * Visits nodes on `tx` until the graph is done (returns 0) or an inline wait
 * ends the segment (returns its delay in ms). Supplied by the executor.
 */
export type WalkGraph = (tx: NodePgDatabase | typeof db, walk: WalkState) => Promise<number>;

/**
 * Run one segment of the walk inside `tx`: visit nodes until the graph is done,
 * an inline wait ends the segment, or a durable wait suspends the run.
 *
 * `failInTx` is the resume path's rule: a thrown error marks the run failed on
 * this transaction (so the consumed wait commits with it). The first run lets
 * the error roll the segment back and marks the run failed outside it.
 */
export async function runSegment(
  tx: NodePgDatabase | typeof db,
  walk: WalkState,
  failInTx: boolean,
  walkGraph: WalkGraph,
): Promise<SegmentEnd> {
  let delayMs: number;
  try {
    delayMs = await walkGraph(tx, walk);
  } catch (err) {
    if (err instanceof WorkflowSuspended) {
      // #4755: commit the suspended run; the resume cron continues it once
      // resumeAt is due. Status stays 'running' (the CHECK has no 'waiting')
      // and the wait lives in metadata, so a crashed resume simply retries.
      await saveWait(tx, walk.executionId, err.state);
      walk.suspended = err;
      return 'suspended';
    }
    if (!failInTx) throw err;
    const message = err instanceof Error ? err.message : String(err);
    await updateExecution(tx, walk.executionId, 'failed', null, message);
    return 'failed';
  }
  if (delayMs > 0) {
    walk.delayMs = delayMs;
    return 'inline-wait';
  }
  // With sends still queued the run is not done until they are delivered. The
  // marker lets whoever delivers the last one (this process or the sweep, if
  // this one dies first) write the final status (#5304).
  if (walk.outbox.length > 0) {
    await markFinishPending(tx, walk.executionId, {
      actionFailures: [...walk.actionFailures],
      outboxIds: walk.outbox.map((item) => item.outboxId),
      ctx: walk.ctx,
    });
    return 'unfinished';
  }
  await finishRun(tx, walk);
  return 'finished';
}

/**
 * After a segment commits: deliver its queued sends, then either write the
 * final status, or sleep through the inline wait (no transaction open) and run
 * the next segment. Returns how the last segment ended.
 *
 * The sends and the sleep run with the caller's pinned client handed back to
 * the pool (withConnectionReleased; finder report finding 5). Dispatch runs a
 * whole workflow inside one withFreshTenantPin, so ending the transaction was
 * not enough: the pinned client stayed checked out, idle, for up to
 * INLINE_WAIT_MAX_MS per wait. The next segment's first query checks out a
 * client again with the run's tenant GUCs restored.
 */
export async function runAfterCommit(
  walk: WalkState,
  first: SegmentEnd,
  failInTx: boolean,
  walkGraph: WalkGraph,
): Promise<SegmentEnd> {
  let end = first;
  for (;;) {
    const failuresBefore = walk.actionFailures.length;
    await withConnectionReleased(() => deliverDeferredActions(db, walk.outbox, walk.actionFailures));
    if (end === 'unfinished') {
      // From the marker and the outbox rows, so a send the sweep took over
      // still counts; a no-op until the last row is done.
      await finaliseIfDrained(walk.tenantId, walk.executionId);
      return 'finished';
    }
    if (end === 'suspended' && walk.suspended && walk.actionFailures.length > failuresBefore) {
      await recordLateFailures(walk, walk.suspended);
    }
    if (end !== 'inline-wait') return end;

    await withConnectionReleased(() => new Promise(r => setTimeout(r, walk.delayMs)));
    const next: { end: SegmentEnd } = { end: 'finished' };
    await db.transaction(async (tx) => {
      next.end = await runSegment(tx, walk, failInTx, walkGraph);
    });
    end = next.end;
  }
}

/**
 * A send that failed after a suspension committed must still count when the
 * run resumes, so the saved wait is rewritten with the longer failures list.
 * The write only lands while the row still holds this same wait: a resume that
 * already consumed it is left alone.
 */
async function recordLateFailures(walk: WalkState, suspended: WorkflowSuspended): Promise<void> {
  await saveWait(db, walk.executionId, { ...suspended.state, actionFailures: [...walk.actionFailures] }, true);
}

/** Persist a run's wait state (#4755); `onlyIfSameWait` guards a rewrite after commit. */
async function saveWait(
  dbOrTx: NodePgDatabase | typeof db,
  executionId: string,
  wait: WaitResumeState,
  onlyIfSameWait = false,
): Promise<void> {
  const byId = eq(workflowExecutions.id, executionId);
  await dbOrTx.update(workflowExecutions)
    .set({ metadata: { wait } })
    .where(onlyIfSameWait
      ? and(byId, sql`${workflowExecutions.metadata}->'wait'->>'nodeId' = ${wait.nodeId}`)
      : byId);
}

/**
 * Write the run's terminal status from the failures collected so far (#3139),
 * plus any send of an earlier segment that the outbox sweep delivered (#5304).
 */
async function finishRun(dbOrTx: NodePgDatabase | typeof db, walk: WalkState): Promise<void> {
  const failures = [...walk.actionFailures, ...await outboxFailures(dbOrTx, walk.executionId, [])];
  // Any failed action => 'failed' run (chk allows it; no migration needed).
  if (failures.length > 0) {
    await updateExecution(dbOrTx, walk.executionId, 'failed', walk.ctx, runFailureMessage(failures));
  } else {
    await updateExecution(dbOrTx, walk.executionId, 'completed', walk.ctx);
  }
}
