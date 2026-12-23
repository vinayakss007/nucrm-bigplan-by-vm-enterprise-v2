/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4691 — the live-chat AI web agent.
 *
 * The AI is not load-bearing: these pin that it answers from the KB when it
 * can, hands off to exactly one ticket when it cannot, and stays silent (no
 * message, no ticket) on a gateway failure, an unusable answer or a session a
 * human already owns.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const TENANT = '11111111-1111-4111-8111-111111111111';
const SESSION = '44444444-4444-4444-8444-444444444444';
const dialect = new PgDialect({} as never);

const H = vi.hoisted(() => ({
  sessionRows: [] as unknown[][],
  recentRows: [] as unknown[][],
  articleRows: [] as unknown[][],
  ticketRows: [] as unknown[][],
  selectWheres: [] as unknown[],
  updateWheres: [] as unknown[],
  inserts: [] as { values: Record<string, unknown> }[],
  updates: [] as Record<string, unknown>[],
  chat: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: 'no-user',
  withTenantContext: <T>(_tenant: string, _user: string, cb: (tx: unknown) => Promise<T>): Promise<T> => cb(tx),
}));
vi.mock('@/lib/ai/gateway', () => ({ chat: H.chat }));
vi.mock('@/lib/logger', () => ({ logger: { warn: H.warn } }));

const queue = (rows: unknown[][]) => ({
  shift: () => rows.shift() ?? [],
});

let selects: ReturnType<typeof queue>;

const tx: Record<string, unknown> = {
  select: () => {
    const node: Record<string, unknown> = {
      from: () => node,
      where: (predicate: unknown) => {
        H.selectWheres.push(predicate);
        return node;
      },
      orderBy: () => node,
      limit: () => Promise.resolve(selects.shift()),
    };
    return node;
  },
  insert: () => ({
    values: (values: Record<string, unknown>) => {
      H.inserts.push({ values });
      return Promise.resolve();
    },
  }),
  update: () => ({
    set: (values: Record<string, unknown>) => {
      H.updates.push(values);
      return {
        where: (predicate: unknown) => {
          H.updateWheres.push(predicate);
          return Promise.resolve();
        },
      };
    },
  }),
};

const { kbSearchTerms, parseAgentAnswer, maybeAnswerWithAi } = await import('@/lib/chat/ai-agent');

beforeEach(() => {
  H.sessionRows = [[{ assignedTo: null }]];
  H.recentRows = [[{ senderType: 'visitor', content: 'do you support invoices?' }]];
  H.articleRows = [[{ title: 'Invoicing', content: 'Create invoices under Billing.' }]];
  H.ticketRows = [[]];
  H.selectWheres = [];
  H.updateWheres = [];
  H.inserts = [];
  H.updates = [];
  H.chat.mockReset();
  H.warn.mockReset();
  selects = queue([]);
});

function queueSelects() {
  const rows = [
    ...H.sessionRows,
    ...H.recentRows,
    ...H.articleRows,
    ...H.ticketRows,
  ];
  selects = queue(rows);
}

const VALID = '{"answer":"Yes - invoices live under Billing.","handoff":false,"reason":""}';

describe('chat AI agent helpers (#4691)', () => {
  it('keeps meaningful words only, deduped and capped', () => {
    expect(kbSearchTerms('How do I create an invoice invoice for a customer?')).toEqual(['create', 'invoice', 'customer']);
    expect(kbSearchTerms('the and for you')).toEqual([]);
    expect(kbSearchTerms('a1b2 c3d4 e5f6 g7h8 i9j0 k1l2 m3n4')).toHaveLength(6);
  });

  it('accepts only a well-formed answer', () => {
    expect(parseAgentAnswer(VALID)).toMatchObject({ handoff: false, answer: 'Yes - invoices live under Billing.' });
    expect(parseAgentAnswer('```json\n{"answer":"ok","handoff":true}\n```')).toMatchObject({ handoff: true, reason: '' });
    expect(parseAgentAnswer('I think they support invoices.')).toBeNull();
    expect(parseAgentAnswer('{"answer":"","handoff":false}')).toBeNull();
    expect(parseAgentAnswer('{"answer":"x","handoff":"yes"}')).toBeNull();
  });
});

describe('maybeAnswerWithAi (#4691)', () => {
  it('stores the bot answer when the model can help', async () => {
    H.chat.mockResolvedValue({ text: VALID });
    queueSelects();

    const result = await maybeAnswerWithAi({ sessionId: SESSION, tenantId: TENANT, visitorContent: 'do you support invoices?' });

    expect(result).toEqual({ replied: true, handoff: false });
    expect(H.inserts.map((i) => i.values)).toEqual([
      { sessionId: SESSION, tenantId: TENANT, senderType: 'bot', content: 'Yes - invoices live under Billing.' },
    ]);
    expect(H.updates).toEqual([]);
  });

  it('hands off with one ticket and puts the session back in the human queue', async () => {
    H.chat.mockResolvedValue({ text: '{"answer":"I will pass this to the team.","handoff":true,"reason":"needs a human"}' });
    queueSelects();

    const result = await maybeAnswerWithAi({ sessionId: SESSION, tenantId: TENANT, visitorContent: 'I need a refund' });

    expect(result).toEqual({ replied: true, handoff: true });
    expect(H.inserts).toHaveLength(2);
    expect(H.inserts[1]!.values).toMatchObject({ tenantId: TENANT, category: 'chat', priority: 'medium' });
    expect(String(H.inserts[1]!.values.body)).toContain(`[chat session ${SESSION}]`);
    expect(H.updates).toEqual([{ status: 'waiting', updatedAt: expect.any(Date) }]);
  });

  it('does not open a second ticket for the same session', async () => {
    H.ticketRows = [[{ id: 'ticket-1' }]];
    H.chat.mockResolvedValue({ text: '{"answer":"Passing it on.","handoff":true,"reason":"asked for a human"}' });
    queueSelects();

    await maybeAnswerWithAi({ sessionId: SESSION, tenantId: TENANT, visitorContent: 'human please' });

    expect(H.inserts).toHaveLength(1); // the bot message only
    expect(H.updates).toHaveLength(1);
  });

  it('stays silent when a human already owns the session', async () => {
    H.sessionRows = [[{ assignedTo: 'agent-1' }]];
    queueSelects();

    const result = await maybeAnswerWithAi({ sessionId: SESSION, tenantId: TENANT, visitorContent: 'hello' });

    expect(result).toEqual({ replied: false, handoff: false });
    expect(H.chat).not.toHaveBeenCalled();
    expect(H.inserts).toEqual([]);
  });

  it('stays silent when the gateway fails', async () => {
    H.chat.mockRejectedValue(new Error('provider down'));
    queueSelects();

    const result = await maybeAnswerWithAi({ sessionId: SESSION, tenantId: TENANT, visitorContent: 'hello' });

    expect(result).toEqual({ replied: false, handoff: false });
    expect(H.warn).toHaveBeenCalled();
    expect(H.inserts).toEqual([]);
  });

  it('stays silent when the answer is unusable', async () => {
    H.chat.mockResolvedValue({ text: 'Sure, invoices are under Billing!' });
    queueSelects();

    const result = await maybeAnswerWithAi({ sessionId: SESSION, tenantId: TENANT, visitorContent: 'invoices?' });

    expect(result).toEqual({ replied: false, handoff: false });
    expect(H.inserts).toEqual([]);
  });

  it('scopes every read and write to the session tenant', async () => {
    H.chat.mockResolvedValue({ text: VALID });
    queueSelects();

    await maybeAnswerWithAi({ sessionId: SESSION, tenantId: TENANT, visitorContent: 'invoices?' });

    for (const predicate of [...H.selectWheres, ...H.updateWheres]) {
      expect(dialect.sqlToQuery(predicate as never).params).toContain(TENANT);
    }
  });
});
