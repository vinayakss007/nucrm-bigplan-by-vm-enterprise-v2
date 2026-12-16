/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4757 — an approval is a step in a workflow.
 *
 * Drives the REAL executeWorkflow / resumeWaitingWorkflow through the approval
 * node: the request row it creates, the #4755 suspension it records, the
 * decision release helper, and the approved/rejected edge selection on resume.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const logError = vi.fn();
const captureError = vi.fn();

vi.mock('@/lib/errors-server', () => ({ logError: (...a: unknown[]) => logError(...a) }));
vi.mock('@/lib/capture-error', () => ({ captureError: (...a: unknown[]) => captureError(...a) }));

// Opaque table references: identity is all eq()/insert() need.
const approvalRequests = { toString: () => 'approval_requests', id: 'approval.id', tenantId: 'approval.tenantId', entityId: 'approval.entityId', entityType: 'approval.entityType' };
const workflowExecutions = { id: 'exec.id', tenantId: 'exec.tenantId', metadata: 'exec.metadata' };
const workflowExecutionLogs = { toString: () => 'workflow_execution_logs' };
const activities = { toString: () => 'activities' };
const workflows = { id: 'wf.id', tenantId: 'wf.tenantId' };
const contacts = { id: 'contacts.id', tenantId: 'contacts.tenantId', deletedAt: 'contacts.deletedAt' };
const deals = { id: 'deals.id', tenantId: 'deals.tenantId', deletedAt: 'deals.deletedAt' };

vi.mock('@/drizzle/schema', () => ({
  approvalRequests, workflowExecutions, workflowExecutionLogs, activities,
  workflows, contacts, deals,
  workflowActionLogs: {}, tasks: {}, callLogs: {},
  integrations: { tenantId: 'i.tenantId', type: 'i.type', isActive: 'i.isActive' },
}));
vi.mock('@/drizzle/relations', () => ({}));
vi.mock('drizzle-orm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  eq: (a: unknown, b: unknown) => ({ __eq: [a, b] }),
  and: (...c: unknown[]) => ({ __and: c }),
  isNull: (a: unknown) => ({ __isNull: a }),
}));

// ── DB harness ──────────────────────────────────────────────────────────────
interface DbHarness {
  selectQueue: unknown[][];
  inserts: Array<{ table: unknown; values: Record<string, unknown> }>;
  updates: Array<{ table: unknown; set: Record<string, unknown> }>;
  db: Record<string, unknown>;
}

function makeHarness(): DbHarness {
  const h: DbHarness = { selectQueue: [], inserts: [], updates: [], db: {} };

  const makeInsert = (table: unknown) => () => ({
    values: (vals: Record<string, unknown>) => {
      h.inserts.push({ table, values: vals });
      const p: Promise<unknown[]> & { returning?: () => Promise<unknown[]> } = Promise.resolve([]);
      // The execution insert needs its id; the approval insert needs its own.
      // Table identity is not reliable here (approval-workflows imports the
      // real schema module), so the returned id is keyed off the values.
      p.returning = () =>
        Promise.resolve([{ id: vals.entityType === 'workflow_execution' ? 'approval-1' : 'exec-1' }]);
      return p;
    },
  });

  const makeUpdate = (table: unknown) => () => ({
    set: (set: Record<string, unknown>) => {
      h.updates.push({ table, set });
      return { where: () => Promise.resolve() };
    },
  });

  const makeSelect = () => () => ({
    from: () => ({
      where: () => {
        const limit = () => Promise.resolve(h.selectQueue.shift() ?? []);
        // The resume/release paths lock the execution row.
        return { limit, for: () => ({ limit }) };
      },
    }),
  });

  const tx = {
    insert: (t: unknown) => makeInsert(t)(),
    update: (t: unknown) => makeUpdate(t)(),
    select: () => makeSelect()(),
  };

  h.db = {
    select: (...a: unknown[]) => makeSelect()(...(a as [])),
    insert: (t: unknown) => makeInsert(t)(),
    update: (t: unknown) => makeUpdate(t)(),
    transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx),
  };
  return h;
}

let harness: DbHarness;
vi.mock('@/drizzle/db', () => ({
  get db() {
    return harness.db;
  },
}));

// ── Graph helpers ───────────────────────────────────────────────────────────
type Node = { id: string; type: string; data?: Record<string, unknown> };
type Edge = { id: string; source: string; target: string; sourceHandle?: string };

const trigger: Node = { id: 'trg', type: 'trigger', data: {} };
const approvalNode: Node = {
  id: 'ap',
  type: 'workflowNode',
  data: { label: 'Approval', nodeType: 'approval', config: { title: 'Big discount', approverRole: 'manager' } },
};
const edge = (source: string, target: string, sourceHandle?: string): Edge => ({
  id: `${source}->${target}`,
  source,
  target,
  ...(sourceHandle ? { sourceHandle } : {}),
});

function queueWorkflow(nodes: Node[], edges: Edge[]) {
  harness.selectQueue.push([
    { id: 'wf-1', tenantId: 't-1', name: 'WF', status: 'active', nodes, edges },
  ]);
}

async function run(opts: Record<string, unknown> = {}) {
  const { executeWorkflow } = await import('@/lib/automation/workflow-executor');
  return executeWorkflow({ tenantId: 't-1', workflowId: 'wf-1', userId: 'u-1', ...opts });
}

function waitUpdate(nodeId: string) {
  return harness.updates.find(
    (u) => (u.set.metadata as { wait?: { nodeId?: string } })?.wait?.nodeId === nodeId,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  harness = makeHarness();
});

describe('approval node execution (#4757)', () => {
  it('creates a workflow-scoped approval request and suspends the run', async () => {
    queueWorkflow([trigger, approvalNode], [edge('trg', 'ap')]);

    expect(await run()).toBe('exec-1');

    const request = harness.inserts.find((i) => i.values.ruleId === 'workflow:ap');
    expect(request).toBeTruthy();
    expect(request!.values).toMatchObject({
      tenantId: 't-1',
      entityType: 'workflow_execution',
      entityId: 'exec-1',
      ruleId: 'workflow:ap',
      status: 'pending',
      requestedBy: 'u-1',
      currentStep: 1,
    });
    expect(request!.values.steps).toEqual([
      expect.objectContaining({ order: 1, approverRole: 'manager', status: 'pending' }),
    ]);
    expect(request!.values.pendingData).toMatchObject({ kind: 'workflow_approval', title: 'Big discount', nodeId: 'ap' });

    const suspended = waitUpdate('ap');
    expect(suspended).toBeTruthy();
    const wait = (suspended!.set.metadata as {
      wait: { resumeAt: string; ctx: { approval?: { requestId?: string } }; visited: string[] };
    }).wait;
    // Far-future timeout: only the decision makes it due.
    expect(new Date(wait.resumeAt).getTime()).toBeGreaterThan(Date.now() + 300 * 24 * 60 * 60 * 1000);
    expect(wait.ctx.approval?.requestId).toBe('approval-1');
    expect(wait.visited).toContain('ap');
    // The run is not completed while it waits.
    expect(harness.updates.find((u) => u.set.status === 'completed')).toBeFalsy();
  });

  it('records the approver user in pending data when no role is configured', async () => {
    queueWorkflow(
      [trigger, { ...approvalNode, data: { label: 'Approval', nodeType: 'approval', config: { approverUser: 'user-7' } } }],
      [edge('trg', 'ap')],
    );

    await run();

    const request = harness.inserts.find((i) => i.values.ruleId === 'workflow:ap');
    expect(request!.values.steps).toEqual([]);
    expect(request!.values.pendingData).toMatchObject({ approverUser: 'user-7' });
  });

  it('a dry run logs the approval and does not create a request or suspend', async () => {
    queueWorkflow([trigger, approvalNode], [edge('trg', 'ap')]);

    await run({ dryRun: true });

    expect(harness.inserts.some((i) => i.values.ruleId !== undefined)).toBe(false);
    expect(harness.inserts.some((i) => String(i.values.message).includes('[dry-run] would request approval'))).toBe(true);
    expect(harness.updates.find((u) => u.set.status === 'completed')).toBeTruthy();
  });
});

describe('approval decision release (#4757)', () => {
  const decided = (over: Record<string, unknown> = {}) => ({
    id: 'approval-1',
    tenantId: 't-1',
    entityType: 'workflow_execution',
    status: 'approved',
    reason: null,
    ...over,
  });

  const suspendedExecution = () => ({
    id: 'exec-9',
    tenantId: 't-1',
    metadata: {
      wait: {
        nodeId: 'ap',
        resumeAt: new Date(Date.now() + 86_400_000).toISOString(),
        visited: ['trg', 'ap'],
        ctx: { approval: { requestId: 'approval-1' } },
        actionFailures: [],
      },
    },
  });

  it('makes the wait due and carries the decision into its context', async () => {
    harness.selectQueue.push([{ id: 'approval-1', entityId: 'exec-9' }]);
    harness.selectQueue.push([suspendedExecution()]);

    const { releaseWorkflowApprovalDecision } = await import('@/lib/automation/workflow-approval');
    await expect(releaseWorkflowApprovalDecision(decided(), 'mgr')).resolves.toBe(true);

    const release = harness.updates.find((u) => (u.set.metadata as { wait?: unknown })?.wait);
    expect(release).toBeTruthy();
    const wait = (release!.set.metadata as {
      wait: { resumeAt: string; ctx: { approval: { decision?: string; decidedBy?: string } } };
    }).wait;
    expect(new Date(wait.resumeAt).getTime()).toBeLessThanOrEqual(Date.now());
    expect(wait.ctx.approval).toMatchObject({ requestId: 'approval-1', decision: 'approved', decidedBy: 'mgr' });

    expect(harness.inserts.some((i) => String(i.values.message).includes('Approval approved by mgr'))).toBe(true);
  });

  it('ignores a decision that belongs to a different request than the wait holds', async () => {
    harness.selectQueue.push([{ id: 'approval-1', entityId: 'exec-9' }]);
    harness.selectQueue.push([{
      ...suspendedExecution(),
      metadata: {
        wait: {
          nodeId: 'ap', resumeAt: new Date().toISOString(), visited: [],
          ctx: { approval: { requestId: 'approval-OLD' } }, actionFailures: [],
        },
      },
    }]);

    const { releaseWorkflowApprovalDecision } = await import('@/lib/automation/workflow-approval');
    await expect(releaseWorkflowApprovalDecision(decided(), 'mgr')).resolves.toBe(false);
    expect(harness.updates).toHaveLength(0);
  });

  it('does nothing for an approval that is not a workflow step', async () => {
    const { releaseWorkflowApprovalDecision } = await import('@/lib/automation/workflow-approval');
    await expect(
      releaseWorkflowApprovalDecision(decided({ entityType: 'deal' }), 'mgr'),
    ).resolves.toBe(false);
    expect(harness.selectQueue).toHaveLength(0);
  });

  it('never throws when releasing fails — the decision is already recorded', async () => {
    harness.selectQueue.push([]);
    const { releaseWorkflowApprovalDecision } = await import('@/lib/automation/workflow-approval');
    await expect(releaseWorkflowApprovalDecision(decided(), 'mgr')).resolves.toBe(false);
  });
});

describe('approval resume edge selection (#4757)', () => {
  const branchGraph = (handles: boolean) => queueWorkflow(
    [
      trigger,
      approvalNode,
      { id: 'yes', type: 'condition', data: {} },
      { id: 'no', type: 'condition', data: {} },
    ],
    [
      edge('trg', 'ap'),
      handles ? edge('ap', 'yes', 'approved') : edge('ap', 'yes'),
      handles ? edge('ap', 'no', 'rejected') : edge('ap', 'no'),
    ],
  );

  const queueResume = (decision?: string) => harness.selectQueue.push([{
    id: 'exec-9',
    workflowId: 'wf-1',
    tenantId: 't-1',
    metadata: {
      wait: {
        nodeId: 'ap',
        resumeAt: new Date(Date.now() - 1000).toISOString(),
        visited: ['trg', 'ap'],
        ctx: { approval: { requestId: 'approval-1', ...(decision ? { decision, decidedBy: 'mgr' } : {}) } },
        actionFailures: [],
      },
    },
  }]);

  const ranNodes = () => harness.inserts
    .map((i) => String(i.values.message ?? ''))
    .filter((m) => m.startsWith('Executing node:'));

  it('follows only the approved edge on approval', async () => {
    queueResume('approved');
    branchGraph(true);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('resumed');

    expect(ranNodes().some((m) => m.includes('(yes)'))).toBe(true);
    expect(ranNodes().some((m) => m.includes('(no)'))).toBe(false);
    expect(harness.updates.find((u) => u.set.status === 'completed')).toBeTruthy();
  });

  it('follows only the rejected edge on rejection', async () => {
    queueResume('rejected');
    branchGraph(true);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('resumed');

    expect(ranNodes().some((m) => m.includes('(no)'))).toBe(true);
    expect(ranNodes().some((m) => m.includes('(yes)'))).toBe(false);
  });

  it('falls back to every child when the approval edges are unlabelled', async () => {
    queueResume('approved');
    branchGraph(false);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('resumed');

    expect(ranNodes().some((m) => m.includes('(yes)'))).toBe(true);
    expect(ranNodes().some((m) => m.includes('(no)'))).toBe(true);
  });

  it('fails the run instead of guessing when no decision is present', async () => {
    queueResume();
    branchGraph(true);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('failed');

    const failed = harness.updates.find((u) => u.set.status === 'failed');
    expect(failed?.set.errorMessage).toBe('Approval wait resumed without a decision');
    expect(ranNodes()).toEqual([]);
  });
});
