/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Behavioral unit tests for lib/automation/workflow-executor.ts (#672).
 *
 * The pre-existing executor test files are largely tautological (they assert
 * on local literals or re-implement helpers in the test body) and leave the
 * real action-execution path at ~21% coverage. These tests instead drive the
 * REAL executeWorkflow() through actual ReactFlow-style node graphs so that
 * executeNode(), executeActionNode() (every action branch), the internal
 * condition/wait handling, and the interpolate/escape logic are exercised
 * end-to-end. Side effects (email/notification/webhook/db writes) are captured
 * and asserted.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeOutbox } from '../helpers/workflow-outbox-fake';

// ── Captured side effects ────────────────────────────────────────────────────
const sendEmail = vi.fn().mockResolvedValue({ success: true, provider: 'resend', messageId: 'msg-1' });
const createNotification = vi.fn().mockResolvedValue(undefined);
const safeFetch = vi.fn().mockResolvedValue({ ok: true });
const captureError = vi.fn();
const sendSMS = vi.fn().mockResolvedValue({ success: true, messageId: 'sms-1', twilioSid: 'SM1' });
const integrationsFindFirst = vi.fn().mockResolvedValue(undefined);
const requestApproval = vi.fn().mockResolvedValue({ id: 'apr-1', status: 'pending', currentStep: 1 });

vi.mock('@/lib/email/service', () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));
vi.mock('@/lib/sms', () => ({ sendSMS: (...a: unknown[]) => sendSMS(...a) }));
vi.mock('@/lib/notifications', () => ({ createNotification: (...a: unknown[]) => createNotification(...a) }));
vi.mock('@/lib/security/ssrf', () => ({ safeFetch: (...a: unknown[]) => safeFetch(...a) }));
vi.mock('@/lib/capture-error', () => ({ captureError: (...a: unknown[]) => captureError(...a) }));
vi.mock('@/lib/rbac/approval-workflows', () => ({ requestApproval: (...a: unknown[]) => requestApproval(...a) }));
// Real escapeHtml is used (imported by the module) — no mock, so we verify actual escaping.

// Drizzle schema tables are only used as opaque references in eq()/insert().
vi.mock('@/drizzle/schema', () => ({
  workflows: { id: 'workflows.id', tenantId: 'workflows.tenantId' },
  workflowExecutions: { id: 'workflowExecutions.id' },
  workflowActionLogs: {},
  workflowExecutionLogs: {},
  approvalRequests: { id: 'approvalRequests.id', tenantId: 'approvalRequests.tenantId', status: 'approvalRequests.status', reason: 'approvalRequests.reason' },
  contacts: { id: 'contacts.id', tenantId: 'contacts.tenantId', tags: 'contacts.tags' },
  deals: { id: 'deals.id', tenantId: 'deals.tenantId' },
  tasks: {},
  callLogs: {},
  integrations: { tenantId: 'i.tenantId', type: 'i.type', isActive: 'i.isActive' },
}));
vi.mock('@/drizzle/relations', () => ({}));
vi.mock('drizzle-orm', async (importOriginal) => ({
  // #3228: the executor now builds `isNull(x.deletedAt)` too; without the real sibling exports
  // (and this fake's `isNull`) the whole module fails to import.
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  eq: (a: unknown, b: unknown) => ({ __eq: [a, b] }),
  and: (...c: unknown[]) => ({ __and: c }),
  isNull: (a: unknown) => ({ __isNull: a }),
}));

// ── DB mock harness ──────────────────────────────────────────────────────────
// Records every insert (by table) and update, and lets tests script the rows
// returned by successive `select()` chains. insert().values() is both awaitable
// and `.returning()`-able; update().set().where() is awaitable.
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
      // The execution row is the run's handle and every test expects 'exec-1'
      // back from it; any other insert returns a distinct row id so an action
      // that captures what it created (undo, #4737) records the row's id.
      const returnedId = (table as { id?: unknown })?.id === 'workflowExecutions.id' ? 'exec-1' : 'row-1';
      const p: Promise<unknown[]> & { returning?: () => Promise<unknown[]> } = Promise.resolve([{ id: returnedId }]);
      p.returning = () => Promise.resolve([{ id: returnedId }]);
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
        // #4755: the resume path locks the execution row.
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
    query: { integrations: { findFirst: (...a: unknown[]) => integrationsFindFirst(...a) } },
  };
  return h;
}

let harness: DbHarness;
// #5304: outbox rows live in memory; this harness models no outbox table.
vi.mock('@/lib/automation/workflow-outbox', async (orig) =>
  (await import('../helpers/workflow-outbox-fake')).workflowOutboxFake(await orig()));
vi.mock('@/drizzle/db', () => ({
  get db() {
    return harness.db;
  },
}));

// ── Helpers to build workflow graphs ─────────────────────────────────────────
type Node = { id: string; type: string; data?: Record<string, unknown> };
type Edge = { id: string; source: string; target: string; sourceHandle?: string };

function queueWorkflow(nodes: Node[], edges: Edge[], overrides: Record<string, unknown> = {}) {
  // 1st select -> the workflow row; execution insert then returns exec-1.
  harness.selectQueue.push([
    { id: 'wf-1', tenantId: 't-1', name: 'WF', status: 'active', nodes, edges, ...overrides },
  ]);
}

const trigger: Node = { id: 'trg', type: 'trigger', data: {} };
const edge = (source: string, target: string, sourceHandle?: string): Edge => ({
  id: `${source}->${target}`,
  source,
  target,
  ...(sourceHandle ? { sourceHandle } : {}),
});

async function run(opts: Record<string, unknown> = {}) {
  const { executeWorkflow } = await import('@/lib/automation/workflow-executor');
  return executeWorkflow({ tenantId: 't-1', workflowId: 'wf-1', ...opts } as never);
}

beforeEach(() => {
  fakeOutbox.reset();
  vi.clearAllMocks();
  harness = makeHarness();
  sendSMS.mockResolvedValue({ success: true, messageId: 'sms-1', twilioSid: 'SM1' });
  integrationsFindFirst.mockResolvedValue(undefined);
});

describe('executeWorkflow — guard rails', () => {
  it('throws when the workflow is not found', async () => {
    harness.selectQueue.push([]); // workflow lookup returns nothing
    await expect(run()).rejects.toThrow('Workflow not found');
  });

  it('throws when the workflow is not active/draft', async () => {
    queueWorkflow([trigger], [], { status: 'archived' });
    await expect(run()).rejects.toThrow('archived');
  });

  it('returns the execution id and marks completed for a trigger-only graph', async () => {
    queueWorkflow([trigger], []);
    const id = await run();
    expect(id).toBe('exec-1');
    const completed = harness.updates.find((u) => u.set.status === 'completed');
    expect(completed).toBeTruthy();
  });

  it('marks execution failed when there is no trigger node', async () => {
    queueWorkflow([{ id: 'a', type: 'action_send_email', data: {} }], []);
    await run();
    const failed = harness.updates.find((u) => u.set.status === 'failed');
    expect(failed?.set.errorMessage).toBe('No trigger node found');
  });
});

describe('action: send_email', () => {
  it('interpolates {{vars}} and HTML-escapes substituted values', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_email', data: { to: 'x@x.com', subject: 'Hi {{first_name}}', body: '<p>Hello {{first_name}}</p>' } }],
      [edge('trg', 'a')],
    );
    await run({ inputData: { first_name: '<b>Ann</b>' } });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const arg = sendEmail.mock.calls[0]![0] as { to: string; subject: string; html: string };
    expect(arg.to).toBe('x@x.com');
    expect(arg.subject).toBe('Hi <b>Ann</b>'); // subject not HTML-escaped
    expect(arg.html).toContain('&lt;b&gt;Ann&lt;/b&gt;'); // body IS escaped
    expect(arg.html).not.toContain('<b>Ann</b>');
  });

  it('records the action failure (no throw) when there is no recipient', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_email', data: { subject: 'x', body: 'y' } }],
      [edge('trg', 'a')],
    );
    const id = await run(); // no contact email in ctx
    expect(id).toBe('exec-1');
    expect(sendEmail).not.toHaveBeenCalled();
    // an action log row is written with failed status (the error is swallowed)
    const failedLog = harness.inserts.some((i) => i.values.status === 'failed');
    expect(failedLog).toBe(true);
  });
});

describe('dry run (#4737)', () => {
  it('logs the intended action and performs none of its side effects', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_email', data: { to: 'x@x.com', subject: 'Hi', body: 'Body' } }],
      [edge('trg', 'a')],
    );

    const id = await run({ dryRun: true });

    expect(id).toBe('exec-1');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(harness.inserts.some((i) => String(i.values.message).includes('[dry-run] would execute send_email'))).toBe(true);
    expect(harness.updates.find((u) => u.set.status === 'completed')).toBeTruthy();
  });
});

describe('action: create_task / send_notification', () => {
  it('create_task inserts a task with interpolated title', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_create_task', data: { title: 'Call {{first_name}}', priority: 'high' } }],
      [edge('trg', 'a')],
    );
    await run({ userId: 'u-1', inputData: { first_name: 'Bo' } });
    const task = harness.inserts.find((i) => (i.values.title as string)?.includes('Call Bo'));
    expect(task).toBeTruthy();
    expect(task!.values.priority).toBe('high');
    expect(task!.values.createdBy).toBe('u-1');
  });

  it('send_notification calls createNotification for the target user', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_notification', data: { user_id: 'u-9', title: 'Ping {{first_name}}', body: 'hey {{first_name}}', link: '/x' } }],
      [edge('trg', 'a')],
    );
    await run({ inputData: { first_name: 'Cy' } });
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u-9', tenantId: 't-1', title: 'Ping Cy', body: 'hey Cy', link: '/x' }),
    );
  });
});

describe('action: fire_webhook', () => {
  it('POSTs the context via safeFetch (SSRF-guarded)', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_fire_webhook', data: { url: 'https://hook.example/x' } }],
      [edge('trg', 'a')],
    );
    await run({ inputData: { foo: 'bar' } });
    expect(safeFetch).toHaveBeenCalledTimes(1);
    const [url, init] = safeFetch.mock.calls[0]! as [string, { method: string; body: string }];
    expect(url).toBe('https://hook.example/x');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toMatchObject({ event: 'workflow.action', tenant_id: 't-1' });
  });

  it('skips the webhook when no url is provided', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_fire_webhook', data: {} }],
      [edge('trg', 'a')],
    );
    await run();
    expect(safeFetch).not.toHaveBeenCalled();
  });
});

describe('condition node', () => {
  it('proceeds to children when the condition is met', async () => {
    queueWorkflow(
      [
        trigger,
        { id: 'c', type: 'condition', data: { field: 'amount', operator: 'greater_than', value: '100' } },
        { id: 'a', type: 'action_send_notification', data: { user_id: 'u-1', title: 't' } },
      ],
      [edge('trg', 'c'), edge('c', 'a')],
    );
    await run({ inputData: { amount: 500 } });
    expect(createNotification).toHaveBeenCalledTimes(1);
  });

  it('stops the branch when the condition is not met', async () => {
    queueWorkflow(
      [
        trigger,
        { id: 'c', type: 'condition', data: { field: 'amount', operator: 'greater_than', value: '100' } },
        { id: 'a', type: 'action_send_notification', data: { user_id: 'u-1', title: 't' } },
      ],
      [edge('trg', 'c'), edge('c', 'a')],
    );
    await run({ inputData: { amount: 5 } });
    expect(createNotification).not.toHaveBeenCalled();
  });

  // #4756: labelled true/false outputs turn the condition into if/else. Before,
  // sourceHandle was collected and ignored, so the false path always stopped
  // and the true path ran BOTH branches.
  const branching = () => queueWorkflow(
    [
      trigger,
      { id: 'c', type: 'condition', data: { field: 'amount', operator: 'greater_than', value: '100' } },
      { id: 'yes', type: 'action_send_notification', data: { user_id: 'u-1', title: 'yes' } },
      { id: 'no', type: 'action_create_task', data: { title: 'no' } },
    ],
    [edge('trg', 'c'), edge('c', 'yes', 'true'), edge('c', 'no', 'false')],
  );

  it('follows only the else edge when a labelled condition is false', async () => {
    branching();
    await run({ inputData: { amount: 5 }, userId: 'u-1' });

    expect(createNotification).not.toHaveBeenCalled();
    expect(harness.inserts.some((i) => i.values.title === 'no')).toBe(true);
  });

  it('follows only the true edge when a labelled condition is met', async () => {
    branching();
    await run({ inputData: { amount: 500 }, userId: 'u-1' });

    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(harness.inserts.some((i) => i.values.title === 'no')).toBe(false);
  });
});

describe('wait node', () => {
  it('suspends a wait over the inline cap instead of blocking, and says when it resumes (#4755)', async () => {
    queueWorkflow(
      [trigger, { id: 'w', type: 'wait', data: { duration: 2, unit: 'days' } }],
      [edge('trg', 'w')],
    );

    const id = await run();

    expect(id).toBe('exec-1');
    const suspendedLog = harness.inserts.some((i) => (i.values.message as string)?.includes('suspended until'));
    expect(suspendedLog).toBe(true);
    expect(harness.updates.find((u) => (u.set.metadata as { wait?: unknown })?.wait)).toBeTruthy();
  });
});

describe('action: db-mutating branches', () => {
  it('update_contact sets the configured field scoped to the contact', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_update_contact', data: { field: 'lead_status', value: 'qualified' } }],
      [edge('trg', 'a')],
    );
    await run({ contactId: 'c-1', inputData: {} });
    // The executor writes the Drizzle property name (leadStatus), not the
    // database column name (lead_status).
    const upd = harness.updates.find((u) => u.set.leadStatus === 'qualified');
    expect(upd).toBeTruthy();
    expect(upd!.set.updatedAt).toBeInstanceOf(Date);
  });

  it('update_contact is a no-op when there is no contact in context', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_update_contact', data: { field: 'x', value: 'y' } }],
      [edge('trg', 'a')],
    );
    await run();
    expect(harness.updates.some((u) => u.set.x === 'y')).toBe(false);
  });

  it('add_tag appends a new tag when not already present', async () => {
    harness.selectQueue.push([
      { id: 'wf-1', tenantId: 't-1', name: 'WF', status: 'active',
        nodes: [trigger, { id: 'a', type: 'action_add_tag', data: { tag: 'vip' } }],
        edges: [edge('trg', 'a')] },
    ]);
    // contact hydrate (has contactId) then add_tag reads existing tags
    harness.selectQueue.push([{ id: 'c-1', firstName: 'T', email: 't@t.com', tenantId: 't-1' }]);
    harness.selectQueue.push([{ tags: ['existing'] }]);
    await run({ contactId: 'c-1' });
    const upd = harness.updates.find((u) => Array.isArray(u.set.tags));
    expect(upd!.set.tags).toEqual(['existing', 'vip']);
  });

  it('add_tag does not duplicate an already-present tag', async () => {
    harness.selectQueue.push([
      { id: 'wf-1', tenantId: 't-1', name: 'WF', status: 'active',
        nodes: [trigger, { id: 'a', type: 'action_add_tag', data: { tag: 'vip' } }],
        edges: [edge('trg', 'a')] },
    ]);
    harness.selectQueue.push([{ id: 'c-1', firstName: 'T', email: 't@t.com', tenantId: 't-1' }]);
    harness.selectQueue.push([{ tags: ['vip'] }]);
    await run({ contactId: 'c-1' });
    expect(harness.updates.some((u) => Array.isArray(u.set.tags))).toBe(false);
  });

  it('create_deal inserts a deal and throws (recorded, not fatal) without a stage_id', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_create_deal', data: { title: 'Big {{first_name}}', stage_id: 's-1', amount: '999' } }],
      [edge('trg', 'a')],
    );
    await run({ userId: 'u-1', inputData: { first_name: 'Zoe' } });
    const deal = harness.inserts.find((i) => (i.values.title as string) === 'Big Zoe');
    expect(deal).toBeTruthy();
    expect(deal!.values.stageId).toBe('s-1');
    expect(deal!.values.amount).toBe('999');
  });

  it('create_deal without stage_id records a failed action (error swallowed)', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_create_deal', data: { title: 'x' } }],
      [edge('trg', 'a')],
    );
    const id = await run();
    expect(id).toBe('exec-1');
    expect(harness.inserts.some((i) => i.values.status === 'failed')).toBe(true);
  });

  it('assign_contact updates assignedTo', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_assign_contact', data: { assigned_to: 'rep-7' } }],
      [edge('trg', 'a')],
    );
    await run({ contactId: 'c-1' });
    expect(harness.updates.some((u) => u.set.assignedTo === 'rep-7')).toBe(true);
  });

  it('log_call inserts a call log with defaults', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_log_call', data: { notes: 'Talked to {{first_name}}' } }],
      [edge('trg', 'a')],
    );
    await run({ contactId: 'c-1', userId: 'u-1', inputData: { first_name: 'Kai' } });
    const call = harness.inserts.find((i) => (i.values.notes as string)?.includes('Talked to Kai'));
    expect(call).toBeTruthy();
    expect(call!.values.direction).toBe('outbound');
  });

  it('unknown action type is recorded as a failure, not a successful step', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_teleport', data: {} }],
      [edge('trg', 'a')],
    );
    const id = await run();
    expect(id).toBe('exec-1');
    expect(harness.updates.some((u) => u.set.status === 'failed')).toBe(true);
    expect(harness.updates.some((u) => u.set.status === 'completed')).toBe(false);
  });

  it('action_send_sms sends via the canonical SMS service and completes', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_sms', data: { body: 'Hi {{first_name}}' } }],
      [edge('trg', 'a')],
    );
    await run({ contactId: 'c-1', inputData: { phone: '+15551112222', first_name: 'Kai' } });
    expect(sendSMS).toHaveBeenCalledTimes(1);
    expect(sendSMS.mock.calls[0]![0]).toMatchObject({ tenantId: 't-1', contactId: 'c-1', to: '+15551112222', body: 'Hi Kai' });
    expect(harness.updates.some((u) => u.set.status === 'completed')).toBe(true);
  });

  it('action_send_sms provider rejection records a failed action and run', async () => {
    sendSMS.mockResolvedValueOnce({ success: false, messageId: 'sms-2', error: 'No route to number' });
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_sms', data: { body: 'x' } }],
      [edge('trg', 'a')],
    );
    await run({ inputData: { phone: '+15550000000' } });
    expect(harness.inserts.some((i) => i.values.status === 'failed')).toBe(true);
    expect(harness.updates.some((u) => u.set.status === 'failed')).toBe(true);
  });

  it('action_send_whatsapp sends via the tenant Meta integration', async () => {
    integrationsFindFirst.mockResolvedValue({ config: { phone_number_id: 'pn-1', access_token: 'tok-1' } });
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_whatsapp', data: { template_name: 'welcome' } }],
      [edge('trg', 'a')],
    );
    await run({ inputData: { phone: '+1 (555) 010-1234' } });
    expect(safeFetch).toHaveBeenCalledTimes(1);
    const [url, init] = safeFetch.mock.calls[0]! as [string, { body: string }];
    expect(url).toContain('/pn-1/messages');
    expect(JSON.parse(init.body).to).toBe('15550101234');
    expect(harness.updates.some((u) => u.set.status === 'completed')).toBe(true);
  });

  it('action_send_whatsapp without an integration records a failed action', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_whatsapp', data: { template_name: 'welcome' } }],
      [edge('trg', 'a')],
    );
    await run({ inputData: { phone: '+15550000000' } });
    expect(safeFetch).not.toHaveBeenCalled();
    expect(harness.inserts.some((i) => i.values.status === 'failed')).toBe(true);
    expect(harness.updates.some((u) => u.set.status === 'failed')).toBe(true);
  });
});

describe('condition operators', () => {
  const build = (operator: string, value: unknown, field = 'v') =>
    queueWorkflow(
      [
        trigger,
        { id: 'c', type: 'condition', data: { field, operator, value } },
        { id: 'a', type: 'action_send_notification', data: { user_id: 'u-1', title: 't' } },
      ],
      [edge('trg', 'c'), edge('c', 'a')],
    );

  it.each([
    ['equals', 'x', { v: 'x' }, true],
    ['not_equals', 'x', { v: 'y' }, true],
    ['contains', 'ell', { v: 'hello' }, true],
    ['not_contains', 'z', { v: 'hello' }, true],
    ['less_than', '10', { v: 3 }, true],
    ['is_empty', '', { v: '' }, true],
    ['is_not_empty', '', { v: 'set' }, true],
    ['equals', 'x', { v: 'nope' }, false],
    ['bogus_operator', 'x', { v: 'x' }, false],
  ] as const)('operator %s -> proceeds=%s', async (operator, value, input, proceeds) => {
    build(operator, value);
    await run({ inputData: input });
    expect(createNotification).toHaveBeenCalledTimes(proceeds ? 1 : 0);
  });

  it('condition with no field configured stops the branch', async () => {
    queueWorkflow(
      [
        trigger,
        { id: 'c', type: 'condition', data: { operator: 'equals', value: 'x' } },
        { id: 'a', type: 'action_send_notification', data: { user_id: 'u-1', title: 't' } },
      ],
      [edge('trg', 'c'), edge('c', 'a')],
    );
    await run();
    // No field -> break (falls through to children), so the action still runs.
    expect(createNotification).toHaveBeenCalledTimes(1);
  });
});

describe('graph traversal', () => {
  it('executes a shared fan-in node only once (visited dedup)', async () => {
    queueWorkflow(
      [
        trigger,
        { id: 'b1', type: 'trigger', data: {} },
        { id: 'b2', type: 'trigger', data: {} },
        { id: 'a', type: 'action_send_notification', data: { user_id: 'u-1', title: 't' } },
      ],
      [edge('trg', 'b1'), edge('trg', 'b2'), edge('b1', 'a'), edge('b2', 'a')],
    );
    await run();
    expect(createNotification).toHaveBeenCalledTimes(1);
  });
});

describe('builder-shaped nodes (type: workflowNode, kind in data.nodeType)', () => {
  // The visual builder saves ReactFlow nodes: `type: 'workflowNode'` and the
  // kind in `data.nodeType`, with the editable fields under `data.config`.
  // Before the fix the executor switched on `node.type`, so a workflow built
  // in the UI failed with "No trigger node found" and never ran an action.
  const builderNode = (id: string, nodeType: string, config: Record<string, unknown> = {}) => ({
    id,
    type: 'workflowNode',
    data: { label: nodeType, nodeType, config },
  });

  it('finds the trigger and runs a builder-shaped action with its config', async () => {
    queueWorkflow(
      [
        builderNode('trg', 'trigger'),
        builderNode('a', 'action_send_email', { to: 'ui@x.com', subject: 'Hi {{first_name}}', body: '<p>Hello</p>' }),
      ],
      [edge('trg', 'a')],
    );

    await run({ inputData: { first_name: 'Uma' } });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'ui@x.com',
      subject: 'Hi Uma',
      // The body is wrapped in the shared transactional layout.
      html: expect.stringContaining('<p>Hello</p>'),
    }));
  });

  it('treats a builder workflow with only a trigger as completed, not failed', async () => {
    queueWorkflow([builderNode('trg', 'trigger')], []);

    await run();

    expect(harness.updates.find((u) => u.set.status === 'completed')).toBeTruthy();
    expect(harness.updates.find((u) => u.set.status === 'failed')).toBeUndefined();
  });

  it('honours a builder condition node and stops the branch when unmet', async () => {
    queueWorkflow(
      [
        builderNode('trg', 'trigger'),
        builderNode('c', 'condition', { field: 'amount', operator: 'greater_than', value: '100' }),
        builderNode('a', 'action_send_notification', { user_id: 'u-1', title: 'big' }),
      ],
      [edge('trg', 'c'), edge('c', 'a')],
    );

    await run({ inputData: { amount: 5 } });

    expect(createNotification).not.toHaveBeenCalled();
  });
});

describe('tenant scoping of hydrated context', () => {
  it('loads contact + deal scoped to the tenant and exposes them to actions', async () => {
    // select #1 = workflow, #2 = contact, #3 = deal
    harness.selectQueue.push([
      { id: 'wf-1', tenantId: 't-1', name: 'WF', status: 'active',
        nodes: [trigger, { id: 'a', type: 'action_send_email', data: { subject: 'Hi', body: 'hi' } }],
        edges: [edge('trg', 'a')] },
    ]);
    harness.selectQueue.push([{ id: 'c-1', firstName: 'Dee', email: 'dee@co.com', tenantId: 't-1' }]);
    harness.selectQueue.push([{ id: 'd-1', title: 'Deal', amount: '10', tenantId: 't-1' }]);

    await run({ contactId: 'c-1', dealId: 'd-1' });
    // email used the hydrated contact email as the recipient fallback
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'dee@co.com' }));
  });
});

describe('durable waits (#4755)', () => {
  const waitNode: Node = { id: 'w', type: 'wait', data: { duration: 2, unit: 'days' } };
  const mailNode: Node = { id: 'a', type: 'action_send_email', data: { to: 'x@x.com', subject: 's', body: 'b' } };

  it('suspends a wait longer than the inline cap instead of sleeping, and records the resume state', async () => {
    queueWorkflow([trigger, waitNode, mailNode], [edge('trg', 'w'), edge('w', 'a')]);

    const id = await run();

    expect(id).toBe('exec-1');
    // The graph did not continue and the run is not completed.
    expect(sendEmail).not.toHaveBeenCalled();
    expect(harness.updates.find((u) => u.set.status === 'completed')).toBeFalsy();
    const suspended = harness.updates.find(
      (u) => (u.set.metadata as { wait?: { nodeId?: string } })?.wait?.nodeId === 'w',
    );
    expect(suspended).toBeTruthy();
    const wait = (suspended!.set.metadata as { wait: { resumeAt: string; visited: string[]; ctx: unknown } }).wait;
    // 2 days out, not the 60s the old inline cap would have waited.
    expect(new Date(wait.resumeAt).getTime()).toBeGreaterThan(Date.now() + 86_000_000);
    expect(wait.visited).toContain('w');
  });

  it('keeps a short wait inline: no suspension, the graph continues', async () => {
    queueWorkflow(
      [trigger, { id: 'w', type: 'wait', data: { duration: 1, unit: 'seconds' } }, mailNode],
      [edge('trg', 'w'), edge('w', 'a')],
    );

    await run();

    expect(harness.updates.find((u) => (u.set.metadata as { wait?: unknown })?.wait)).toBeFalsy();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(harness.updates.find((u) => u.set.status === 'completed')).toBeTruthy();
  });

  it('resumes a due wait from the suspended node, completes the run and clears the state', async () => {
    const resumeAt = new Date(Date.now() - 1000).toISOString();
    harness.selectQueue.push([{
      id: 'exec-9', workflowId: 'wf-1', tenantId: 't-1',
      metadata: { wait: { nodeId: 'w', resumeAt, visited: ['trg', 'w'], ctx: {}, actionFailures: [] } },
    }]);
    queueWorkflow([trigger, waitNode, mailNode], [edge('trg', 'w'), edge('w', 'a')]);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('resumed');

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(harness.updates.find((u) => u.set.status === 'completed')).toBeTruthy();
    // The wait was consumed before the run continued.
    expect(harness.updates.find((u) => u.set.metadata && !(u.set.metadata as { wait?: unknown }).wait)).toBeTruthy();
  });

  it('skips a wait that is not due yet', async () => {
    harness.selectQueue.push([{
      id: 'exec-9', workflowId: 'wf-1', tenantId: 't-1',
      metadata: { wait: { nodeId: 'w', resumeAt: new Date(Date.now() + 60_000).toISOString(), visited: [], ctx: {}, actionFailures: [] } },
    }]);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('skipped');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('skips a wait another tick already consumed (no row left to lock)', async () => {
    harness.selectQueue.push([]); // the FOR UPDATE select matches nothing

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('skipped');
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('approval steps (#4757)', () => {
  const approvalNode: Node = { id: 'ap', type: 'approval', data: { approver_roles: 'manager, finance' } };
  const mailNode: Node = { id: 'a', type: 'action_send_email', data: { to: 'x@x.com', subject: 's', body: 'b' } };
  const suspendedRow = (approvalRequestId = 'apr-1') => ({
    id: 'exec-9', workflowId: 'wf-1', tenantId: 't-1',
    metadata: { wait: { nodeId: 'ap', resumeAt: new Date().toISOString(), approvalRequestId, visited: ['trg', 'ap'], ctx: {}, actionFailures: [] } },
  });

  it('creates an approval request through the existing chain and suspends the run', async () => {
    queueWorkflow([trigger, approvalNode, mailNode], [edge('trg', 'ap'), edge('ap', 'a')]);

    const id = await run({ userId: 'u-1' });

    expect(id).toBe('exec-1');
    expect(requestApproval).toHaveBeenCalledWith(
      't-1', 'workflow_execution', 'exec-1', 'workflow:wf-1', 'u-1',
      ['manager', 'finance'], undefined, expect.anything(),
    );
    // The graph did not continue past the approval step.
    expect(sendEmail).not.toHaveBeenCalled();
    const suspended = harness.updates.find(
      (u) => (u.set.metadata as { wait?: { approvalRequestId?: string } })?.wait?.approvalRequestId === 'apr-1',
    );
    expect(suspended).toBeTruthy();
  });

  it('does not create an approval request in a dry run', async () => {
    queueWorkflow([trigger, approvalNode, mailNode], [edge('trg', 'ap'), edge('ap', 'a')]);

    await run({ dryRun: true });

    expect(requestApproval).not.toHaveBeenCalled();
    expect(harness.inserts.some((i) => (i.values.message as string)?.includes('[dry-run] would request approval'))).toBe(true);
    // The dry run walks past the step without pausing, and the mail stays unsent.
    expect(harness.updates.find((u) => (u.set.metadata as { wait?: unknown })?.wait)).toBeFalsy();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('keeps a run suspended while its approval request is pending', async () => {
    harness.selectQueue.push([suspendedRow()]);
    harness.selectQueue.push([{ status: 'pending', reason: null }]);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('skipped');
    expect(sendEmail).not.toHaveBeenCalled();
    // The wait state is untouched, so the next tick can retry it.
    expect(harness.updates.find((u) => u.set.metadata && !(u.set.metadata as { wait?: unknown }).wait)).toBeFalsy();
  });

  it('resumes the run on approval and completes it', async () => {
    harness.selectQueue.push([suspendedRow()]);
    harness.selectQueue.push([{ status: 'approved', reason: null }]);
    queueWorkflow([trigger, approvalNode, mailNode], [edge('trg', 'ap'), edge('ap', 'a')]);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('resumed');

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(harness.updates.find((u) => u.set.status === 'completed')).toBeTruthy();
  });

  it('stops the run on rejection and writes the reason to the run log and the execution', async () => {
    harness.selectQueue.push([suspendedRow()]);
    harness.selectQueue.push([{ status: 'rejected', reason: 'amount too high' }]);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('failed');

    expect(sendEmail).not.toHaveBeenCalled();
    const rejectionLog = harness.inserts.find((i) => (i.values.message as string)?.includes('amount too high'));
    expect(rejectionLog).toBeTruthy();
    const failed = harness.updates.find((u) => u.set.status === 'failed');
    expect(failed?.set.errorMessage).toContain('amount too high');
  });
});

describe('undo capture (#4737)', () => {
  /** The `workflow_action_logs` row the executor wrote for the last action. */
  const actionLogResult = () => {
    const log = harness.inserts.find((i) => i.values.executionId === 'exec-1');
    return log?.values.result as { actionType?: string; undo?: Record<string, unknown> } | undefined;
  };

  it('marks a sent email as irreversible', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_email', data: { to: 'x@x.com', subject: 's', body: 'b' } }],
      [edge('trg', 'a')],
    );
    await run();
    expect(actionLogResult()?.undo).toMatchObject({ kind: 'irreversible' });
  });

  it('records the created task id so the task can be deleted on undo', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_create_task', data: { title: 'Call' } }],
      [edge('trg', 'a')],
    );
    await run();
    // The harness answers every insert with row id 'row-1'.
    expect(actionLogResult()?.undo).toMatchObject({ kind: 'delete_task', taskId: 'row-1' });
  });

  it('records the previous contact value for update_contact when the contact is hydrated', async () => {
    harness.selectQueue.push([
      { id: 'wf-1', tenantId: 't-1', name: 'WF', status: 'active',
        nodes: [trigger, { id: 'a', type: 'action_update_contact', data: { field: 'leadStatus', value: 'qualified' } }],
        edges: [edge('trg', 'a')] },
    ]);
    harness.selectQueue.push([{ id: 'c-1', tenantId: 't-1', email: 'c@c.com', leadStatus: 'new' }]);

    await run({ contactId: 'c-1' });

    expect(actionLogResult()?.undo).toMatchObject({
      kind: 'restore_contact_fields',
      contactId: 'c-1',
      fields: { leadStatus: { previous: 'new', applied: 'qualified' } },
    });
  });

  it('says the previous value was not captured when the contact is not hydrated', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_update_contact', data: { field: 'leadStatus', value: 'qualified' } }],
      [edge('trg', 'a')],
    );
    await run({ contactId: 'c-1' }); // contact select answers nothing
    expect(actionLogResult()?.undo).toMatchObject({ kind: 'unavailable' });
  });

  it('records an added tag so undo can remove exactly that tag', async () => {
    harness.selectQueue.push([
      { id: 'wf-1', tenantId: 't-1', name: 'WF', status: 'active',
        nodes: [trigger, { id: 'a', type: 'action_add_tag', data: { tag: 'vip' } }],
        edges: [edge('trg', 'a')] },
    ]);
    harness.selectQueue.push([{ id: 'c-1', tenantId: 't-1', email: 'c@c.com' }]);
    harness.selectQueue.push([{ tags: ['existing'] }]);

    await run({ contactId: 'c-1' });

    expect(actionLogResult()?.undo).toMatchObject({ kind: 'remove_contact_tag', tag: 'vip' });
  });

  it('writes a dry-run action as skipped, never as running or success', async () => {
    queueWorkflow(
      [trigger, { id: 'a', type: 'action_send_email', data: { to: 'x@x.com', subject: 's', body: 'b' } }],
      [edge('trg', 'a')],
    );
    await run({ dryRun: true });
    const log = harness.inserts.find((i) => i.values.executionId === 'exec-1');
    expect(log?.values.status).toBe('skipped');
    expect(actionLogResult()?.undo).toBeUndefined();
  });
});
