/**
 * In-memory stand-in for lib/automation/workflow-outbox.ts (#5304), for unit
 * tests that drive the workflow executor against a mocked `db`.
 *
 * Those harnesses model only the chains the executor used before the outbox;
 * this fake keeps the outbox rows in a Map with the real state machine
 * (pending -> sending -> sent | failed, claim only from pending) and writes the
 * final status through the real updateExecution on the mocked `db`, so status
 * assertions keep reading the same `update()` calls.
 *
 * Usage (vi.mock is hoisted, so import inside the factory):
 *   vi.mock('@/lib/automation/workflow-outbox', async (orig) =>
 *     (await import('../helpers/workflow-outbox-fake')).workflowOutboxFake(await orig()));
 */
import { db } from '@/drizzle/db';
import { updateExecution } from '@/lib/automation/workflow-execution-status';
import type * as Real from '@/lib/automation/workflow-outbox';

export interface FakeOutboxRow {
  id: string;
  tenantId: string;
  executionId: string;
  actionType: string;
  payload: unknown;
  data: Record<string, unknown>;
  undo: unknown;
  status: 'pending' | 'sending' | 'sent' | 'failed';
  claimedBy: 'inline' | 'sweep' | null;
  error: string | null;
}

export const fakeOutbox = {
  rows: new Map<string, FakeOutboxRow>(),
  markers: new Map<string, Real.FinishMarker>(),
  next: 0,
  reset() {
    this.rows.clear();
    this.markers.clear();
    this.next = 0;
  },
};

export function workflowOutboxFake(real: typeof Real): typeof Real {
  const failuresOf = (executionId: string, finalIds: string[]) =>
    [...fakeOutbox.rows.values()]
      .filter((r) => r.executionId === executionId && r.status === 'failed'
        && (r.claimedBy === 'sweep' || finalIds.includes(r.id)))
      .map((r) => `${r.actionType}: ${r.error ?? 'failed'}`);

  return {
    ...real,
    queueOutboxRow: async (_tx, row) => {
      const id = `outbox-${++fakeOutbox.next}`;
      fakeOutbox.rows.set(id, { ...row, id, status: 'pending', claimedBy: null, error: null });
      return id;
    },
    claimOutboxRow: async (_tenantId, id, by) => {
      const row = fakeOutbox.rows.get(id);
      if (!row || row.status !== 'pending') return null;
      row.status = 'sending';
      row.claimedBy = by;
      return { ...row, undo: row.undo as Real.ClaimedOutboxRow['undo'] };
    },
    completeOutboxRow: async (_tenantId, id, error) => {
      const row = fakeOutbox.rows.get(id);
      if (!row || row.status !== 'sending') return;
      row.status = error === null ? 'sent' : 'failed';
      row.error = error;
    },
    outboxFailures: async (_db, executionId, finalIds) => failuresOf(executionId, finalIds),
    markFinishPending: async (_tx, executionId, marker) => {
      fakeOutbox.markers.set(executionId, marker);
    },
    finaliseIfDrained: async (_tenantId, executionId) => {
      const marker = fakeOutbox.markers.get(executionId);
      if (!marker) return false;
      const open = [...fakeOutbox.rows.values()]
        .some((r) => r.executionId === executionId && (r.status === 'pending' || r.status === 'sending'));
      if (open) return false;
      fakeOutbox.markers.delete(executionId);
      const failures = [...marker.actionFailures, ...failuresOf(executionId, marker.outboxIds)];
      if (failures.length > 0) {
        await updateExecution(db, executionId, 'failed', marker.ctx, real.runFailureMessage(failures));
      } else {
        await updateExecution(db, executionId, 'completed', marker.ctx);
      }
      return true;
    },
  };
}
