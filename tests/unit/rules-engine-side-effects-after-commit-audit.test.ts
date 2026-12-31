/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The rules engine (lib/automation/engine.ts) performs external side effects
 * only after the rule's transaction commits.
 *
 * It ran send_email, send_sms, send_whatsapp, fire_webhook, send_notification
 * and ai_draft inside `db.transaction`: the pooled connection was held across
 * each network call, and an action that threw after a send rolled the run back
 * with the mail already out, so the retry sent it again.
 *
 * The fake `db.transaction` below tracks whether a transaction is open and
 * discards its writes on a throw, and every external entry point records
 * whether it was called inside one.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeOutbox } from '../helpers/workflow-outbox-fake';

interface Harness {
  inTx: boolean;
  /** Ordered: 'begin', 'commit', 'rollback', and 'send:<what>' for each external call. */
  events: string[];
  /** External calls made while a transaction was open. */
  callsInTx: string[];
  /** Committed in-transaction inserts. */
  committed: Array<Record<string, unknown>>;
  /** Outer (non-transaction) inserts: the failed-run log. */
  outerInserts: Array<Record<string, unknown>>;
  /** Outer updates: a run's post-commit outcome. */
  outerUpdates: Array<Record<string, unknown>>;
  /** Throw from any tx insert carrying this title. */
  failTitle: string | null;
  /** True while withConnectionReleased has handed the pinned client back. */
  released: boolean;
  /** External calls made while the pinned client was still held. */
  callsHoldingClient: string[];
}
let h: Harness;

function external(name: string) {
  return () => {
    h.events.push(`send:${name}`);
    if (h.inTx) h.callsInTx.push(name);
    if (!h.released) h.callsHoldingClient.push(name);
  };
}

const sendEmail = vi.fn();
const sendSmsViaService = vi.fn();
const sendWhatsAppViaIntegration = vi.fn();
const safeFetch = vi.fn();
const createNotification = vi.fn();
const chat = vi.fn();
const captureError = vi.fn();

vi.mock('@/lib/email/service', () => ({ sendEmail: (...a: unknown[]) => { external('email')(); return sendEmail(...a); } }));
vi.mock('@/lib/automation/send-channels', () => ({
  sendSmsViaService: (...a: unknown[]) => { external('sms')(); return sendSmsViaService(...a); },
  sendWhatsAppViaIntegration: (...a: unknown[]) => { external('whatsapp')(); return sendWhatsAppViaIntegration(...a); },
}));
vi.mock('@/lib/security/ssrf', () => ({ safeFetch: (...a: unknown[]) => { external('webhook')(); return safeFetch(...a); } }));
vi.mock('@/lib/notifications', () => ({ createNotification: (...a: unknown[]) => { external('notification')(); return createNotification(...a); } }));
vi.mock('@/lib/ai/gateway', () => ({
  chat: (...a: unknown[]) => { external('ai')(); return chat(...a); },
  GatewayError: class GatewayError extends Error { code = 'unavailable'; },
}));
vi.mock('@/lib/capture-error', () => ({ captureError: (...a: unknown[]) => captureError(...a) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withFreshTenantPin: (_t: string, _u: string | undefined, fn: () => unknown) => fn(),
  // The outcome write's own short transaction: recorded on the outer db, and it must not open while a send runs.
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn((await import('@/drizzle/db')).db),
}));
vi.mock('@/lib/db/request-connection', () => ({
  withConnectionReleased: async (fn: () => Promise<unknown>) => {
    h.released = true;
    try { return await fn(); } finally { h.released = false; }
  },
}));
vi.mock('@/lib/db/tenant-carrier', () => ({ getTenantCarrier: () => undefined }));
// #5377: rule sends are outbox rows; this harness models no outbox table.
vi.mock('@/lib/automation/workflow-outbox', async (orig) =>
  (await import('../helpers/workflow-outbox-fake')).workflowOutboxFake(await orig()));

const findMany = vi.fn();

function txTables(pending: Array<Record<string, unknown>>) {
  return {
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        const settle = () => (h.failTitle && values['title'] === h.failTitle)
          ? Promise.reject(new Error('task write exploded'))
          : (pending.push(values), Promise.resolve([{ id: 'row-1' }]));
        return { then: (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) => settle().then(ok, err) };
      },
    }),
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
    select: () => ({ from: () => ({ where: () => ({ limit: () => Promise.resolve([]) }) }) }),
  };
}

vi.mock('@/drizzle/db', () => ({
  db: {
    query: { automations: { findMany: (...a: unknown[]) => findMany(...a) } },
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        h.outerInserts.push(values);
        return { catch: () => Promise.resolve() };
      },
    }),
    update: () => ({
      set: (set: Record<string, unknown>) => {
        h.outerUpdates.push(set);
        return { where: () => Promise.resolve() };
      },
    }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const pending: Array<Record<string, unknown>> = [];
      h.inTx = true;
      h.events.push('begin');
      try {
        const out = await fn(txTables(pending));
        h.committed.push(...pending);
        h.events.push('commit');
        return out;
      } catch (err) {
        h.events.push('rollback');
        throw err;
      } finally {
        h.inTx = false;
      }
    },
  },
}));

type Action = { type: string; config?: Record<string, unknown> };

const allSends: Action[] = [
  { type: 'send_email', config: { to: 'a@example.com', subject: 'Hi {{first_name}}', body: 'Body' } },
  { type: 'send_sms', config: { to: '+15550001111', body: 'Hi' } },
  { type: 'send_whatsapp', config: { to: '+15550001111', template_name: 'welcome' } },
  { type: 'fire_webhook', config: { url: 'https://hook.example/x' } },
  { type: 'send_notification', config: { user_id: 'u-1', title: 'Heads up' } },
  { type: 'ai_draft', config: { user_id: 'u-1', prompt: 'Draft a note for {{first_name}}' } },
];

async function fire(actions: Action[]) {
  findMany.mockResolvedValue([
    { id: 'auto-1', name: 'Rule', tenantId: 't-1', triggerType: 'contact.created', isActive: true, conditions: [], actions },
  ]);
  const { evaluateAutomations } = await import('@/lib/automation/engine');
  await evaluateAutomations({ tenantId: 't-1', userId: 'u-1', event: 'contact.created', data: { first_name: 'Ada', contact_id: 'c-1' } });
}

const runRow = () => h.committed.find((r) => r['automationId'] === 'auto-1');

beforeEach(() => {
  vi.clearAllMocks();
  h = { inTx: false, events: [], callsInTx: [], committed: [], outerInserts: [], outerUpdates: [], failTitle: null, released: false, callsHoldingClient: [] };
  fakeOutbox.reset();
  fakeOutbox.ruleRunError = (id) => (h.committed.find((r) => r['id'] === id)?.['errorMessage'] as string | null) ?? null;
  sendEmail.mockResolvedValue({ success: true, messageId: 'm-1' });
  sendSmsViaService.mockResolvedValue({ success: true });
  sendWhatsAppViaIntegration.mockResolvedValue({ success: true });
  safeFetch.mockResolvedValue({ ok: true, status: 200 });
  createNotification.mockResolvedValue(true);
  chat.mockResolvedValue({ text: 'Dear Ada' });
});

describe('rules engine: external side effects run only after the commit', () => {
  it('no external call happens while db.transaction is open', async () => {
    await fire([...allSends, { type: 'create_task', config: { title: 'Follow up' } }]);

    expect(h.callsInTx).toEqual([]);
    // Every kind of send did go out (notification twice: send_notification and the AI draft's review note).
    expect(h.events.filter((e) => e.startsWith('send:'))).toEqual([
      'send:email', 'send:sms', 'send:whatsapp', 'send:webhook', 'send:notification', 'send:ai', 'send:notification',
    ]);
  });

  it('every send runs with the pinned client handed back to the pool (#5363)', async () => {
    await fire(allSends);

    expect(h.events.filter((e) => e.startsWith('send:'))).toHaveLength(7);
    expect(h.callsHoldingClient).toEqual([]);
  });

  it('sends happen after the commit, in action order', async () => {
    await fire(allSends);

    const commitAt = h.events.indexOf('commit');
    expect(commitAt).toBeGreaterThan(-1);
    const sendIdx = h.events.map((e, i) => (e.startsWith('send:') ? i : -1)).filter((i) => i >= 0);
    expect(sendIdx.length).toBe(7);
    expect(sendIdx.every((i) => i > commitAt)).toBe(true);
    // Resolved at action time with the same interpolation as before.
    expect(sendEmail.mock.calls[0]![0]).toMatchObject({ to: 'a@example.com', subject: 'Hi Ada' });
    expect(chat.mock.calls[0]![0]).toMatchObject({ messages: [{ role: 'user', content: 'Draft a note for Ada' }] });
  });

  it('a failure after a send step leaves nothing sent', async () => {
    h.failTitle = 'Boom';
    await fire([...allSends, { type: 'create_task', config: { title: 'Boom' } }]);

    expect(h.events).toContain('rollback');
    expect(h.events.some((e) => e.startsWith('send:'))).toBe(false);
    expect(h.committed).toEqual([]);
    // The run is logged failed by the outer path, and no outcome update follows.
    expect(h.outerInserts).toHaveLength(1);
    expect(h.outerInserts[0]).toMatchObject({ status: 'failed', errorMessage: 'task write exploded' });
    expect(h.outerUpdates).toEqual([]);
  });

  it('commits the run as running, then writes success once the sends went out', async () => {
    await fire([{ type: 'create_task', config: { title: 'Follow up' } }, allSends[0]!]);

    expect(h.committed.some((r) => r['title'] === 'Follow up')).toBe(true);
    expect(runRow()).toMatchObject({ status: 'running', errorMessage: null });
    expect(h.outerUpdates).toEqual([{ status: 'success', errorMessage: null }]);
  });

  it('a rejected send fails the run after the commit, and the committed writes stay', async () => {
    sendEmail.mockResolvedValue({ success: false, error: '550 suppressed' });
    await fire([{ type: 'create_task', config: { title: 'Follow up' } }, allSends[0]!]);

    expect(h.committed.some((r) => r['title'] === 'Follow up')).toBe(true);
    expect(h.outerUpdates).toEqual([{ status: 'failed', errorMessage: 'send_email: 550 suppressed' }]);
    expect(h.outerInserts).toEqual([]);
  });

  it('a send that throws is recorded and the remaining sends still go out', async () => {
    sendSmsViaService.mockRejectedValue(new Error('network down'));
    await fire([allSends[1]!, allSends[0]!]);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(captureError).toHaveBeenCalled();
    expect(h.outerUpdates).toEqual([{ status: 'failed', errorMessage: 'send_sms: network down' }]);
    // Never a second run row from the outer failed-run path.
    expect(h.outerInserts).toEqual([]);
  });

  it('in-transaction failures and send failures both reach the run row', async () => {
    safeFetch.mockResolvedValue({ ok: false, status: 500, text: async () => '' });
    await fire([{ type: 'create_deal', config: {} }, allSends[3]!]);

    expect(h.outerUpdates).toEqual([{
      status: 'failed',
      errorMessage: 'create_deal: no pipeline stage configured; fire_webhook: endpoint returned HTTP 500',
    }]);
  });

  it('a rule with no sends writes its final status in the transaction, as before', async () => {
    await fire([{ type: 'create_task', config: { title: 'Follow up' } }]);

    expect(runRow()).toMatchObject({ status: 'success', errorMessage: null });
    expect(h.outerUpdates).toEqual([]);
  });
});
