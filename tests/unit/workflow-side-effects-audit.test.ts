/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Database audit C1: the workflow executor ran the whole graph in one DB
 * transaction that also sent email/SMS/WhatsApp/webhooks and slept for inline
 * waits. A rollback undid the DB writes but not the sends (a retry re-sent),
 * and the sleep held a pooled connection and the run's row locks.
 *
 * These tests drive the real executeWorkflow / resumeWaitingWorkflow against a
 * db mock that records when a transaction is open, and assert that:
 *  - sends happen only after the transaction that queued them commits;
 *  - a segment that rolls back sends nothing it queued;
 *  - an inline wait sleeps with no transaction open, between two segments.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeOutbox } from '../helpers/workflow-outbox-fake';

interface Harness {
  events: string[];
  inTx: boolean;
  /** Table name whose insert rejects inside a transaction. */
  failInsertInto: string | null;
  /** Like Postgres: after one failed statement every later one in the transaction fails. */
  txAborted: boolean;
  selectQueue: unknown[][];
  updates: Array<{ table: string; set: Record<string, unknown>; inTx: boolean }>;
  inserts: Array<{ table: string; values: Record<string, unknown>; inTx: boolean }>;
}
let h: Harness;

const sendEmail = vi.fn(async () => {
  h.events.push(`send:email${h.inTx ? ':IN-TX' : ''}`);
  return { success: true };
});
const sendSMS = vi.fn(async () => {
  h.events.push(`send:sms${h.inTx ? ':IN-TX' : ''}`);
  return { success: true };
});
const safeFetch = vi.fn(async () => {
  h.events.push(`send:webhook${h.inTx ? ':IN-TX' : ''}`);
  return { ok: true };
});
const createNotification = vi.fn(async () => {
  h.events.push(`send:notification${h.inTx ? ':IN-TX' : ''}`);
  return { id: 'n-1' };
});

vi.mock('@/lib/email/service', () => ({ sendEmail: (...a: unknown[]) => (sendEmail as (...x: unknown[]) => unknown)(...a) }));
vi.mock('@/lib/sms', () => ({ sendSMS: (...a: unknown[]) => (sendSMS as (...x: unknown[]) => unknown)(...a) }));
vi.mock('@/lib/notifications', () => ({ createNotification: (...a: unknown[]) => (createNotification as (...x: unknown[]) => unknown)(...a) }));
vi.mock('@/lib/security/ssrf', () => ({ safeFetch: (...a: unknown[]) => (safeFetch as (...x: unknown[]) => unknown)(...a) }));
vi.mock('@/lib/capture-error', () => ({ captureError: vi.fn() }));
vi.mock('@/lib/rbac/approval-workflows', () => ({ requestApproval: vi.fn() }));
vi.mock('@/lib/cron/tenant-scope', () => ({ sweepTenants: vi.fn() }));

vi.mock('@/drizzle/schema', () => ({
  workflows: { __name: 'workflows', id: 'workflows.id', tenantId: 'workflows.tenantId' },
  workflowExecutions: { __name: 'workflow_executions', id: 'workflowExecutions.id', metadata: 'workflowExecutions.metadata' },
  workflowActionLogs: { __name: 'workflow_action_logs' },
  workflowExecutionLogs: { __name: 'workflow_execution_logs' },
  approvalRequests: { __name: 'approval_requests' },
  contacts: { __name: 'contacts', id: 'contacts.id', tenantId: 'contacts.tenantId' },
  deals: { __name: 'deals', id: 'deals.id', tenantId: 'deals.tenantId' },
  tasks: { __name: 'tasks', id: 'tasks.id' },
  callLogs: { __name: 'call_logs' },
  tenants: { __name: 'tenants' },
  integrations: { __name: 'integrations' },
}));
vi.mock('drizzle-orm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  eq: (a: unknown, b: unknown) => ({ __eq: [a, b] }),
  and: (...c: unknown[]) => ({ __and: c }),
  isNull: (a: unknown) => ({ __isNull: a }),
}));

const tableName = (t: unknown) => String((t as { __name?: string })?.__name ?? 'unknown');

function tables() {
  return {
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        const name = tableName(table);
        h.inserts.push({ table: name, values, inTx: h.inTx });
        const id = name === 'workflow_executions' ? 'exec-1' : 'row-1';
        if (h.inTx && h.failInsertInto === name) h.txAborted = true;
        const result = h.inTx && h.txAborted
          ? Promise.reject(new Error(`insert into ${h.failInsertInto} failed`))
          : Promise.resolve([{ id }]);
        result.catch(() => undefined);
        return Object.assign(result, { returning: () => result });
      },
    }),
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => {
        h.updates.push({ table: tableName(table), set, inTx: h.inTx });
        return { where: () => Promise.resolve() };
      },
    }),
    select: () => ({
      from: () => ({
        where: () => {
          const limit = () => Promise.resolve(h.selectQueue.shift() ?? []);
          return { limit, for: () => ({ limit }) };
        },
      }),
    }),
  };
}

// #5304: outbox rows live in memory; this harness models no outbox table.
vi.mock('@/lib/automation/workflow-outbox', async (orig) =>
  (await import('../helpers/workflow-outbox-fake')).workflowOutboxFake(await orig()));
vi.mock('@/drizzle/db', () => ({
  get db() {
    return {
      ...tables(),
      query: { integrations: { findFirst: async () => ({ config: { phone_number_id: 'pn', access_token: 'tok' } }) } },
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        h.events.push('tx:begin');
        h.inTx = true;
        try {
          const out = await fn(tables());
          h.events.push('tx:commit');
          return out;
        } catch (err) {
          h.events.push('tx:rollback');
          throw err;
        } finally {
          h.inTx = false;
          h.txAborted = false;
        }
      },
    };
  },
}));

type Node = { id: string; type: string; data?: Record<string, unknown> };
const trigger: Node = { id: 'trg', type: 'trigger', data: {} };
const mail = (id: string): Node => ({ id, type: 'action_send_email', data: { to: 'x@x.com', subject: id, body: 'b' } });
const task: Node = { id: 't', type: 'action_create_task', data: { title: 'Follow up' } };
const chain = (...ids: string[]) => ids.slice(1).map((id, i) => ({ id: `${ids[i]}->${id}`, source: ids[i]!, target: id }));

async function run(nodes: Node[], edges: ReturnType<typeof chain>) {
  h.selectQueue.push([{ id: 'wf-1', tenantId: 't-1', name: 'WF', status: 'active', nodes, edges }]);
  const { executeWorkflow } = await import('@/lib/automation/workflow-executor');
  return executeWorkflow({ tenantId: 't-1', workflowId: 'wf-1' });
}

const finalStatus = () => [...h.updates].reverse().find((u) => typeof u.set.status === 'string');

beforeEach(() => {
  fakeOutbox.reset();
  vi.clearAllMocks();
  h = { events: [], inTx: false, failInsertInto: null, txAborted: false, selectQueue: [], updates: [], inserts: [] };
});

describe('workflow sends run only after the transaction commits (audit C1)', () => {
  it('delivers email, SMS, WhatsApp, webhook and notification after the commit, never inside it', async () => {
    const nodes: Node[] = [
      trigger,
      mail('m'),
      { id: 's', type: 'action_send_sms', data: { to: '+15550001111', body: 'hi' } },
      { id: 'w', type: 'action_send_whatsapp', data: { to: '+15550001111', template_name: 'hello' } },
      { id: 'h', type: 'action_fire_webhook', data: { url: 'https://hook.example/x' } },
      { id: 'n', type: 'action_send_notification', data: { user_id: 'u-1', title: 'ping' } },
    ];
    await run(nodes, chain('trg', 'm', 's', 'w', 'h', 'n'));

    expect(h.events).toEqual([
      'tx:begin', 'tx:commit',
      'send:email', 'send:sms', 'send:webhook' /* WhatsApp goes through safeFetch */, 'send:webhook', 'send:notification',
    ]);
    // The status is written after the sends, from their real outcomes.
    expect(finalStatus()).toMatchObject({ inTx: false, set: { status: 'completed' } });
    const actionLogs = h.inserts.filter((i) => i.table === 'workflow_action_logs');
    expect(actionLogs).toHaveLength(5);
    expect(actionLogs.every((l) => !l.inTx && l.values.status === 'success')).toBe(true);
  });

  it('a node failure after a send step rolls back and sends nothing', async () => {
    h.failInsertInto = 'tasks';
    await run([trigger, mail('m'), task], chain('trg', 'm', 't'));

    expect(h.events).toContain('tx:rollback');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(finalStatus()?.set).toMatchObject({ status: 'failed', errorMessage: 'insert into tasks failed' });
  });

  it('a send that fails after the commit still fails the run', async () => {
    sendEmail.mockImplementationOnce(async () => ({ success: false, error: '550 rejected' }) as never);
    await run([trigger, mail('m'), task], chain('trg', 'm', 't'));

    expect(h.inserts.some((i) => i.table === 'tasks' && i.inTx)).toBe(true);
    expect(finalStatus()).toMatchObject({ inTx: false, set: { status: 'failed' } });
    expect(String(finalStatus()!.set.errorMessage)).toContain('550 rejected');
  });

  it('a send queued before a durable wait is delivered after the suspension commits', async () => {
    const longWait: Node = { id: 'lw', type: 'wait', data: { duration: 2, unit: 'days' } };
    await run([trigger, mail('m'), longWait, mail('after')], chain('trg', 'm', 'lw', 'after'));

    expect(h.events).toEqual(['tx:begin', 'tx:commit', 'send:email']);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(h.updates.find((u) => (u.set.metadata as { wait?: unknown })?.wait)?.inTx).toBe(true);
  });

  it('a send that fails after a suspension commits is added to the saved wait, so the resumed run still fails', async () => {
    sendEmail.mockImplementationOnce(async () => ({ success: false, error: '550 rejected' }) as never);
    const longWait: Node = { id: 'lw', type: 'wait', data: { duration: 2, unit: 'days' } };
    await run([trigger, mail('m'), longWait], chain('trg', 'm', 'lw'));

    const rewrite = h.updates.filter((u) => (u.set.metadata as { wait?: unknown })?.wait).at(-1)!;
    expect(rewrite.inTx).toBe(false);
    const wait = (rewrite.set.metadata as { wait: { nodeId: string; actionFailures: string[] } }).wait;
    expect(wait.nodeId).toBe('lw');
    expect(wait.actionFailures).toEqual(['send_email: 550 rejected']);
  });

  it('resume delivers its sends after the locked resume transaction commits', async () => {
    h.selectQueue.push([{
      id: 'exec-9', workflowId: 'wf-1', tenantId: 't-1',
      metadata: { wait: { nodeId: 'lw', resumeAt: new Date(Date.now() - 1000).toISOString(), visited: ['trg', 'lw'], ctx: {}, actionFailures: [] } },
    }]);
    h.selectQueue.push([{ id: 'wf-1', tenantId: 't-1', nodes: [trigger, { id: 'lw', type: 'wait', data: {} }, mail('after')], edges: chain('trg', 'lw', 'after') }]);

    const { resumeWaitingWorkflow } = await import('@/lib/automation/workflow-executor');
    await expect(resumeWaitingWorkflow('exec-9')).resolves.toBe('resumed');

    expect(h.events).toEqual(['tx:begin', 'tx:commit', 'send:email']);
    // The wait was consumed inside the locked transaction.
    expect(h.updates.find((u) => JSON.stringify(u.set.metadata) === '{}')?.inTx).toBe(true);
    expect(finalStatus()).toMatchObject({ inTx: false, set: { status: 'completed' } });
  });
});

describe('inline waits never sleep inside a transaction (audit C1)', () => {
  let sleeps: Array<{ ms: number; inTx: boolean }>;
  beforeEach(() => {
    sleeps = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if ((ms ?? 0) >= 1000) {
        sleeps.push({ ms: ms!, inTx: h.inTx });
        h.events.push(`sleep:${ms}`);
        return real(fn, 0);
      }
      return real(fn, ms);
    }) as typeof setTimeout);
  });
  afterEach(() => vi.restoreAllMocks());

  it('commits before the wait, sleeps with no transaction open, then runs the rest in a new one', async () => {
    const shortWait: Node = { id: 'sw', type: 'wait', data: { duration: 5, unit: 'seconds' } };
    await run([trigger, mail('before'), shortWait, task, mail('after')], chain('trg', 'before', 'sw', 't', 'after'));

    expect(sleeps).toEqual([{ ms: 5000, inTx: false }]);
    expect(h.events).toEqual([
      'tx:begin', 'tx:commit', 'send:email',
      'sleep:5000',
      'tx:begin', 'tx:commit', 'send:email',
    ]);
    expect(h.inserts.find((i) => i.table === 'tasks')?.inTx).toBe(true);
    expect(finalStatus()).toMatchObject({ inTx: false, set: { status: 'completed' } });
  });

  it('keeps the walk order across the wait: sibling branches still run after it', async () => {
    const shortWait: Node = { id: 'sw', type: 'wait', data: { duration: 2, unit: 'seconds' } };
    const edges = [...chain('trg', 'sw', 'a'), ...chain('trg', 'b')];
    await run([trigger, shortWait, mail('a'), mail('b')], edges);

    expect(sendEmail.mock.calls.map((c) => (c as unknown as [{ subject: string }])[0].subject)).toEqual(['a', 'b']);
    expect(sleeps).toEqual([{ ms: 2000, inTx: false }]);
  });
});
