/**
 * Regression tests for lib/whatsapp/webhook-processor.ts (audit H-A, H-B).
 *
 * H-B: the status-update loop must scope the whatsapp_messages update by the
 *      owning tenant (resolved from the receiving phone number id), not by the
 *      provider message id alone — otherwise a callback/colliding id could flip
 *      another tenant's message row.
 * H-A: an inbound message whose (tenant, external_id) already exists must be
 *      skipped entirely (no duplicate insert, no messageCount increment).
 *
 * We spy on drizzle-orm's `eq`/`and` to capture the exact predicates used, and
 * stub the db so no real database is needed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const dialect = new PgDialect({} as never);

const warming = vi.hoisted(() => ({ replyId: null as string | null }));
vi.mock('@/lib/replies/record-warming-reply', () => ({
  recordWarmingReplyFromInbound: async () => warming.replyId,
}));
vi.mock('@/lib/lead-warming/reply-analyzer', () => ({
  analyzeReply: vi.fn(async () => ({
    intent: 'interested', intentConfidence: 80, sentiment: 'positive', sentimentScore: 60,
    summary: 'Wants pricing', suggestedAction: 'Send pricing', extractedEntities: {},
    requiresFollowUp: true, analyzedBy: 'rules',
  })),
}));

interface EqCall { column?: string; value: unknown; }
const eqCalls: EqCall[] = [];

vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return {
    ...actual,
    eq: (col: unknown, value: unknown) => {
      const c = col as { name?: string };
      eqCalls.push({ column: c?.name, value });
      return actual.eq(col as never, value as never);
    },
  };
});

// Controls what the processor's selects answer during a run.
const state: {
  integration: { tenantId: string } | null;
  contact: { id: string } | null;
  conversation: { id: string; contactId: string | null } | null;
  existingMessage: { id: string } | null;
  updateWheres: unknown[];
  updateSets: unknown[];
  inserts: string[];
} = {
  integration: null, contact: null, conversation: null, existingMessage: null,
  updateWheres: [], updateSets: [], inserts: [],
};

/** The rows the processor's own `tx.select(...)` should answer for a given table. */
function rowsFor(name: string): unknown[] {
  if (name === 'integrations') return state.integration ? [{ id: 'int-1', ...state.integration }] : [];
  if (name === 'contacts') return state.contact ? [state.contact] : [];
  if (name === 'whatsapp_conversations') return state.conversation ? [state.conversation] : [];
  if (name === 'whatsapp_messages') return state.existingMessage ? [state.existingMessage] : [];
  return [];
}

vi.mock('@/drizzle/db', async () => {
  // Resolved inside the factory: a table's SQL name is not a stable property of the
  // object, and guessing it is how this stub silently answers `[]` for `integrations`.
  const { getTableName } = await import('drizzle-orm');
  const tableName = (tbl: unknown) => getTableName(tbl as never);

  const makeUpdate = () => ({
    set: (vals: unknown) => {
      state.updateSets.push(vals);
      return {
        // `returning` for callers like pauseSequencesForReply; awaiting the
        // object itself is harmless for the plain updates.
        where: (cond: unknown) => {
          state.updateWheres.push(cond);
          return { returning: () => Promise.resolve([]) };
        },
      };
    },
  });
  // `execute` is a no-op: 0142's claim and `withTenantContext` both start their
  // transaction with a set_config, and the GUC plumbing itself is
  // whatsapp-webhook-tenant-context-3246.test.ts's job. This file is about the
  // predicates the statements carry (H-A, H-B).
  const select = () => ({
    from: (tbl: unknown) => {
      const name = tableName(tbl);
      const chain = {
        where: () => chain,
        limit: () => Promise.resolve(rowsFor(name)),
        then: (res: (v: unknown) => unknown) => Promise.resolve(rowsFor(name)).then(res),
      };
      return chain;
    },
  });
  const tx = {
    // Both context helpers issue `SELECT set_config(...)` on the handle before the
    // statements below run; answering empty keeps the test on the predicates.
    execute: () => Promise.resolve([]),
    select,
    insert: (tbl: unknown) => ({
      values: () => {
        state.inserts.push(tableName(tbl));
        return { returning: () => Promise.resolve([{ id: 'new-id', contactId: state.contact?.id ?? null }]) };
      },
    }),
    update: makeUpdate,
  };
  return {
    db: {
      transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx),
      update: makeUpdate,
    },
  };
});

const TENANT = 'tenant-A';

describe('processWhatsAppPayload', () => {
  beforeEach(() => {
    eqCalls.length = 0;
    state.integration = { tenantId: TENANT };
    state.contact = null;
    state.conversation = { id: 'conv-1', contactId: null };
    state.existingMessage = null;
    state.updateWheres = [];
    state.updateSets = [];
    state.inserts = [];
    warming.replyId = null;
  });

  it('H-B: scopes the status update by tenant_id (not external_id alone)', async () => {
    const { processWhatsAppPayload } = await import('@/lib/whatsapp/webhook-processor');
    await processWhatsAppPayload({
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'phone-1' },
        statuses: [{ id: 'wamid.STATUS', status: 'read' }],
      } }] }],
    });
    // The status UPDATE must have been filtered on BOTH external_id and tenant_id.
    const cols = eqCalls.map((c) => c.column);
    expect(cols).toContain('external_id');
    const tenantEq = eqCalls.find((c) => c.column === 'tenant_id' && c.value === TENANT);
    expect(tenantEq, 'status update must be tenant-scoped').toBeTruthy();
  });

  it('H-B: skips the status update entirely when no integration owns the number', async () => {
    state.integration = null; // unknown receiving number
    const { processWhatsAppPayload } = await import('@/lib/whatsapp/webhook-processor');
    await processWhatsAppPayload({
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'unknown-phone' },
        statuses: [{ id: 'wamid.X', status: 'read' }],
      } }] }],
    });
    expect(state.updateWheres.length, 'no global status write when integration unresolved').toBe(0);
  });

  it('H-A: skips duplicate inbound message (already stored external_id)', async () => {
    state.existingMessage = { id: 'already-there' };
    const { processWhatsAppPayload } = await import('@/lib/whatsapp/webhook-processor');
    await processWhatsAppPayload({
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'phone-1' },
        messages: [{ id: 'wamid.DUP', from: '15551230000', type: 'text', text: { body: 'hi' } }],
      } }] }],
    });
    // No message insert and no conversation messageCount update should happen.
    expect(state.inserts.length, 'duplicate inbound must not insert').toBe(0);
    expect(state.updateWheres.length, 'duplicate inbound must not bump messageCount').toBe(0);
  });

  it('#4691: analyzes a new inbound reply and stores it tenant-scoped', async () => {
    state.contact = { id: 'contact-1' };
    state.conversation = { id: 'conv-1', contactId: 'contact-1' };
    const { analyzeReply } = await import('@/lib/lead-warming/reply-analyzer');
    const { processWhatsAppPayload } = await import('@/lib/whatsapp/webhook-processor');

    await processWhatsAppPayload({
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'phone-1' },
        messages: [{ id: 'wamid.NEW', from: '15551230000', type: 'text', text: { body: 'how much is the pro plan?' } }],
      } }] }],
    });

    expect(analyzeReply).toHaveBeenCalledTimes(1);
    const where = dialect.sqlToQuery(state.updateWheres.at(-1) as never);
    expect(where.sql).toContain('"whatsapp_messages"."tenant_id"');
    expect(where.sql).toContain('"whatsapp_messages"."id"');
    expect(where.params).toContain(TENANT);
    const metadata = dialect.sqlToQuery((state.updateSets.at(-1) as { metadata: unknown }).metadata as never);
    expect(metadata.sql).toContain('||');
    expect(metadata.params.join(' ')).toContain('"intent":"interested"');
  });

  it('#4691: leaves a warming reply to the warming cron instead of analyzing twice', async () => {
    state.contact = { id: 'contact-1' };
    state.conversation = { id: 'conv-1', contactId: 'contact-1' };
    warming.replyId = 'wr-1';
    const { analyzeReply } = await import('@/lib/lead-warming/reply-analyzer');
    const { processWhatsAppPayload } = await import('@/lib/whatsapp/webhook-processor');

    await processWhatsAppPayload({
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'phone-1' },
        messages: [{ id: 'wamid.WARM', from: '15551230000', type: 'text', text: { body: 'sounds good' } }],
      } }] }],
    });

    expect(analyzeReply).not.toHaveBeenCalled();
  });
});
