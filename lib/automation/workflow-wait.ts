/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Durable wait state for the workflow executor (#4755).
 *
 * The executor used to sleep in-process for at most 60s, so a "wait 2 days"
 * step was silently shortened and could not survive a deploy. A wait longer
 * than INLINE_WAIT_MAX_MS now suspends the run instead: executeNode throws
 * WorkflowSuspended, the execution transaction commits the resume state into
 * `workflow_executions.metadata.wait`, and the resume cron continues the graph
 * from the suspended node's children once `resumeAt` is due.
 *
 * Why metadata and not a new status or table: `workflow_executions.status` is
 * guarded by chk_workflow_executions_status ('running','completed','failed',
 * 'cancelled'), and the row already carries JSONB metadata, so a wait is
 * expressed with no migration. The run stays 'running' while it waits: a
 * crashed resume leaves the row exactly as it was (the resume transaction
 * rolls back), so the next tick retries it.
 */

/** A wait longer than this suspends the run instead of sleeping in-process. */
export const INLINE_WAIT_MAX_MS = 60_000;

/** Everything the resume path needs to continue a suspended run. */
export interface WaitResumeState {
  /** The wait node that suspended; the resume continues from its children. */
  nodeId: string;
  /**
   * ISO timestamp at which the run may continue. Present on time waits, and on
   * approval waits too (#4757): the resume sweep selects on it, while the
   * approval's own state decides whether the run may actually continue.
   */
  resumeAt?: string;
  /**
   * #4757: the approval request this run is waiting on. When set, the resume
   * path continues only after the request is approved and fails the run with
   * the rejection reason when it is rejected.
   */
  approvalRequestId?: string;
  /** The triggering actor, kept for the resumed run's RLS context. */
  userId?: string;
  /** Executor path state at suspension. */
  visited: string[];
  ctx: Record<string, unknown>;
  actionFailures: string[];
}

/** Thrown by executeNode to unwind the run to its transaction boundary. */
export class WorkflowSuspended {
  constructor(readonly state: WaitResumeState) {}
}

/** Parse the persisted wait state out of an execution's metadata, if any. */
export function readWaitState(metadata: unknown): WaitResumeState | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const wait = (metadata as Record<string, unknown>)['wait'];
  if (!wait || typeof wait !== 'object') return null;
  const w = wait as Record<string, unknown>;
  if (typeof w['nodeId'] !== 'string') return null;
  // #4757: an approval wait has a request id instead of a due time; a run with
  // neither cannot be resumed and is treated as if it had no wait state.
  const resumeAt = typeof w['resumeAt'] === 'string' ? w['resumeAt'] : undefined;
  const approvalRequestId = typeof w['approvalRequestId'] === 'string' ? w['approvalRequestId'] : undefined;
  if (!resumeAt && !approvalRequestId) return null;
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  return {
    nodeId: w['nodeId'],
    resumeAt,
    approvalRequestId,
    userId: typeof w['userId'] === 'string' ? w['userId'] : undefined,
    visited: strings(w['visited']),
    ctx: w['ctx'] && typeof w['ctx'] === 'object' ? (w['ctx'] as Record<string, unknown>) : {},
    actionFailures: strings(w['actionFailures']),
  };
}
