/**
 * #4737 — undo for workflow runs.
 *
 * The executor records an `undo` record beside each action's result; this
 * suite drives the reader/planner and the applier against a fake client that
 * (a) records every statement and (b) renders each WHERE predicate, so the
 * tenant predicate is asserted rather than assumed.
 */
import { describe, it, expect } from 'vitest';
import { getTableName } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  applyUndoStep,
  classifyUndo,
  planUndo,
  undoWorkflowExecution,
  type ActionLogSnapshot,
} from '@/lib/automation/workflow-undo';

const TENANT = 'a1111111-1111-4111-8111-111111111111';
const dialect = new PgDialect({} as never);

interface FakeState {
  selects: unknown[][];
  returning: unknown[][];
  updates: { table: string; set: Record<string, unknown> }[];
  inserts: { table: string; values: Record<string, unknown> }[];
  predicates: unknown[];
}

function makeState(): FakeState {
  return { selects: [], returning: [], updates: [], inserts: [], predicates: [] };
}

/** The narrow client workflow-undo.ts accepts, faked and recording. */
function makeDb(state: FakeState) {
  const update = (table: unknown) => ({
    set: (set: Record<string, unknown>) => ({
      where: (pred: unknown) => {
        state.predicates.push(pred);
        state.updates.push({ table: getTableName(table as never), set });
        const p = Promise.resolve(undefined) as Promise<unknown> & { returning?: () => Promise<unknown[]> };
        p.returning = async () => state.returning.shift() ?? [];
        return p;
      },
    }),
  });
  const select = () => ({
    from: () => ({
      where: (pred: unknown) => {
        state.predicates.push(pred);
        return {
          limit: async () => state.selects.shift() ?? [],
          orderBy: async () => state.selects.shift() ?? [],
          for: () => ({ limit: async () => state.selects.shift() ?? [] }),
        };
      },
    }),
  });
  const insert = (table: unknown) => ({
    values: async (values: Record<string, unknown>) => {
      state.inserts.push({ table: getTableName(table as never), values });
    },
  });
  return { select, update, insert } as never;
}

const log = (id: string, status: string, result: unknown): ActionLogSnapshot => ({ id, status, result });

describe('classifyUndo', () => {
  it('reads every category the executor can record', () => {
    expect(classifyUndo({ undo: { kind: 'irreversible', reason: 'sent' } })).toEqual({ kind: 'irreversible', reason: 'sent' });
    expect(classifyUndo({ undo: { kind: 'unavailable', reason: 'unknown' } })).toEqual({ kind: 'unavailable', reason: 'unknown' });
    expect(classifyUndo({ undo: { kind: 'delete_task', taskId: 't' } })).toEqual({ kind: 'reversible' });
    expect(classifyUndo({ actionType: 'send_email' })).toEqual({ kind: 'none' });
  });

  it('reports an already reversed action as undone, whatever its record says', () => {
    expect(classifyUndo({ undo: { kind: 'delete_task', taskId: 't' }, undoneAt: '2026-12-18T00:00:00Z' })).toEqual({ kind: 'undone' });
  });
});

describe('planUndo', () => {
  it('plans reversible actions newest first and separates the rest', () => {
    const plan = planUndo([
      log('1', 'success', { actionType: 'create_task', undo: { kind: 'delete_task', taskId: 't1' } }),
      log('2', 'success', { actionType: 'send_email', undo: { kind: 'irreversible', reason: 'sent' } }),
      log('3', 'failed', { actionType: 'create_task', undo: { kind: 'delete_task', taskId: 't2' } }),
      log('4', 'success', { actionType: 'add_tag', undo: { kind: 'remove_contact_tag', contactId: 'c', tag: 'vip' } }),
      log('5', 'success', { actionType: 'update_contact', undo: { kind: 'unavailable', reason: 'not captured' } }),
      log('6', 'success', { actionType: 'create_task', undo: { kind: 'delete_task', taskId: 't3' }, undoneAt: '2026-12-18T00:00:00Z' }),
    ]);

    expect(plan.steps.map((s) => s.logId)).toEqual(['4', '1']);
    expect(plan.irreversible.map((s) => s.logId)).toEqual(['2']);
    expect(plan.unavailable.map((s) => s.logId)).toEqual(['5']);
    expect(plan.alreadyUndone).toBe(1);
    expect(plan.ignored).toBe(1);
  });

  it('never plans an action that did not succeed', () => {
    const plan = planUndo([log('1', 'running', { undo: { kind: 'delete_task', taskId: 't' } })]);
    expect(plan.steps).toHaveLength(0);
    expect(plan.ignored).toBe(1);
  });
});

describe('applyUndoStep', () => {
  it('soft-deletes a task the run created', async () => {
    const state = makeState();
    state.returning.push([{ id: 'task-1' }]);

    const outcome = await applyUndoStep(makeDb(state), TENANT, { kind: 'delete_task', taskId: 'task-1' });

    expect(outcome.status).toBe('undone');
    expect(state.updates[0]!.table).toBe('tasks');
    expect(state.updates[0]!.set.deletedAt).toBeInstanceOf(Date);
  });

  it('skips a row somebody already deleted', async () => {
    const state = makeState();
    state.returning.push([]);
    const outcome = await applyUndoStep(makeDb(state), TENANT, { kind: 'delete_task', taskId: 'task-1' });
    expect(outcome).toEqual({ status: 'skipped', reason: 'the task is already gone' });
  });

  it('deletes a created deal AND gives the tenant its deal slot back', async () => {
    const state = makeState();
    state.returning.push([{ id: 'deal-1' }]);

    await applyUndoStep(makeDb(state), TENANT, { kind: 'delete_deal', dealId: 'deal-1' });

    expect(state.updates.map((u) => u.table)).toEqual(['deals', 'tenants']);
    // Atomic SQL decrement, never a JS read-modify-write (#2344).
    const decrement = state.updates[1]!.set.currentDeals;
    expect(dialect.sqlToQuery(decrement as never).sql).toContain('GREATEST');
  });

  it('removes exactly the tag the run added', async () => {
    const state = makeState();
    state.selects.push([{ tags: ['existing', 'vip'] }]);

    const outcome = await applyUndoStep(makeDb(state), TENANT, {
      kind: 'remove_contact_tag', contactId: 'c-1', tag: 'vip', previousTags: ['existing'],
    });

    expect(outcome.status).toBe('undone');
    expect(state.updates[0]!.set.tags).toEqual(['existing']);
  });

  it('leaves a tag set that changed after the run alone', async () => {
    const state = makeState();
    state.selects.push([{ tags: ['existing', 'vip', 'later'] }]);
    const outcome = await applyUndoStep(makeDb(state), TENANT, {
      kind: 'remove_contact_tag', contactId: 'c-1', tag: 'vip', previousTags: ['existing'],
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'the contact tags changed after this run' });
    expect(state.updates).toHaveLength(0);
  });

  it('restores a contact field only while it still holds what the run wrote', async () => {
    const state = makeState();
    state.selects.push([{ id: 'c-1', leadStatus: 'qualified' }]);

    const outcome = await applyUndoStep(makeDb(state), TENANT, {
      kind: 'restore_contact_fields',
      contactId: 'c-1',
      fields: { leadStatus: { previous: 'new', applied: 'qualified' } },
    });

    expect(outcome.status).toBe('undone');
    expect(state.updates[0]!.set.leadStatus).toBe('new');
  });

  it('refuses to clobber a field edited after the run', async () => {
    const state = makeState();
    state.selects.push([{ id: 'c-1', leadStatus: 'contacted' }]);

    const outcome = await applyUndoStep(makeDb(state), TENANT, {
      kind: 'restore_contact_fields',
      contactId: 'c-1',
      fields: { leadStatus: { previous: 'new', applied: 'qualified' } },
    });

    expect(outcome).toEqual({ status: 'skipped', reason: "the contact's leadStatus changed after this run" });
    expect(state.updates).toHaveLength(0);
  });
});

describe('undoWorkflowExecution', () => {
  const execution = (overrides: Record<string, unknown> = {}) => ({
    id: 'exec-1', status: 'completed', metadata: {},
    ...overrides,
  });

  it('refuses a run that does not belong to the tenant (no row under the tenant predicate)', async () => {
    const state = makeState();
    state.selects.push([]);
    const res = await undoWorkflowExecution(makeDb(state), { executionId: 'exec-1', tenantId: TENANT });
    expect(res).toEqual({ refused: 'not_found' });
  });

  it('refuses a run that is still running', async () => {
    const state = makeState();
    state.selects.push([execution({ status: 'running' })]);
    const res = await undoWorkflowExecution(makeDb(state), { executionId: 'exec-1', tenantId: TENANT });
    expect(res).toEqual({ refused: 'running' });
  });

  it('reverses the reversible actions, marks the logs and records the summary on the run', async () => {
    const state = makeState();
    state.selects.push([execution()]);
    state.selects.push([
      { id: 'log-1', status: 'success', result: { actionType: 'create_task', undo: { kind: 'delete_task', taskId: 'task-1' } } },
      { id: 'log-2', status: 'success', result: { actionType: 'send_email', undo: { kind: 'irreversible', reason: 'sent' } } },
    ]);
    state.returning.push([{ id: 'task-1' }]);

    const res = await undoWorkflowExecution(makeDb(state), {
      executionId: 'exec-1', tenantId: TENANT, userId: 'u-1', now: new Date('2026-12-18T00:00:00Z'),
    });

    expect(res.summary).toMatchObject({ undone: 1, skipped: 0, irreversible: 1, alreadyUndone: 0 });
    // The action log carries the reversal marker...
    const marked = state.updates.find((u) => (u.set.result as { undoneAt?: string })?.undoneAt);
    expect(marked).toBeTruthy();
    expect((marked!.set.result as { undoneBy?: string }).undoneBy).toBe('u-1');
    // ...the execution metadata the summary...
    const metadata = state.updates.find((u) => (u.set.metadata as { undo?: unknown })?.undo);
    expect(metadata).toBeTruthy();
    // ...and the run log says what happened.
    expect(state.inserts.some((i) => i.values.stepName === 'undo')).toBe(true);
  });

  it('is a no-op on a second undo: reversed logs are not reversed again', async () => {
    const state = makeState();
    state.selects.push([execution({ metadata: { undo: { undone: 1 } } })]);
    state.selects.push([
      { id: 'log-1', status: 'success', result: { actionType: 'create_task', undo: { kind: 'delete_task', taskId: 'task-1' }, undoneAt: '2026-12-18T00:00:00Z' } },
    ]);

    const res = await undoWorkflowExecution(makeDb(state), { executionId: 'exec-1', tenantId: TENANT });

    expect(res.summary).toMatchObject({ undone: 0, alreadyUndone: 1 });
    expect(state.updates.some((u) => u.table === 'tasks')).toBe(false);
  });

  it('scopes every statement it issues to the tenant', async () => {
    const state = makeState();
    state.selects.push([execution()]);
    state.selects.push([
      { id: 'log-1', status: 'success', result: { actionType: 'create_task', undo: { kind: 'delete_task', taskId: 'task-1' } } },
    ]);
    state.returning.push([{ id: 'task-1' }]);

    await undoWorkflowExecution(makeDb(state), { executionId: 'exec-1', tenantId: TENANT });

    expect(state.predicates.length).toBeGreaterThan(0);
    for (const pred of state.predicates) {
      const { params } = dialect.sqlToQuery(pred as never);
      expect(params).toContain(TENANT);
    }
  });
});
