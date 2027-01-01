/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * finder3 #10: bounces and complaints were attributed only through sequence
 * tracking rows. Other sends were dropped, or applied to another workspace
 * that had once sequenced the address, and the handlers matched the contact
 * email case-sensitively.
 *
 * Pinned here:
 *  - sendEmail({ tenantId }) records the provider message id per recipient
 *    (lib/email/send-record.ts), so the webhook's message-id lookup finds it;
 *  - platform mail (no tenantId) records nothing;
 *  - a failed record never fails the send;
 *  - the bounce, complaint and reply handlers compare lower(email).
 * The attribution rule itself (message id only) is in
 * resend-webhook-scope-2406.test.ts and resend-webhook-tenant-adoption-3246.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { getTableName, type SQL } from 'drizzle-orm';

const TENANT = '11111111-1111-4111-8111-111111111111';
const CONTACT = '33333333-3333-4333-8333-333333333333';

const H = vi.hoisted(() => ({
  inserts: [] as Array<{ table: string; values: unknown }>,
  wheres: [] as Array<{ table: string; where: unknown }>,
  tenantDbCalls: [] as string[],
  failInsert: false,
}));

function tx() {
  const chain = (table: string): Record<string, unknown> => {
    const self: Record<string, unknown> = {
      set: () => self,
      where: (w: unknown) => { H.wheres.push({ table, where: w }); return self; },
      limit: () => self,
      for: () => self,
      returning: async () => [],
      then: (res: (v: unknown) => unknown) => Promise.resolve([]).then(res),
    };
    return self;
  };
  return {
    insert: (t: object) => ({
      values: async (values: unknown) => {
        if (H.failInsert) throw new Error('insert refused');
        H.inserts.push({ table: getTableName(t as never), values });
      },
    }),
    update: (t: object) => chain(getTableName(t as never)),
    select: () => ({ from: (t: object) => chain(getTableName(t as never)) }),
  };
}

vi.mock('@/lib/db/tenant-client', () => ({
  withTenantDb: async (tenantId: string, _u: string, fn: (t: unknown) => unknown) => {
    H.tenantDbCalls.push(tenantId);
    return fn(tx());
  },
}));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: async (_t: string, _u: string, fn: (t: unknown) => unknown) => fn(tx()),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/replies/stop-on-reply', () => ({ pauseSequencesForReply: vi.fn(async () => 0) }));
vi.mock('@/lib/integrations/resend-config', () => ({ getTenantResendConfig: vi.fn(async () => null) }));

const dialect = new PgDialect();

beforeEach(() => {
  H.inserts = [];
  H.wheres = [];
  H.tenantDbCalls = [];
  H.failInsert = false;
});

describe('recordProviderSend', () => {
  it('stores tenant, contact, recipient and provider message id on email_tracking', async () => {
    const { recordProviderSend } = await import('@/lib/email/send-record');
    const ok = await recordProviderSend({ tenantId: TENANT, contactId: CONTACT, to: 'Jane@Acme.com', subject: 'Hi', messageId: 'msg-1' });
    expect(ok).toBe(true);
    expect(H.tenantDbCalls).toEqual([TENANT]);
    expect(H.inserts).toEqual([{
      table: 'email_tracking',
      values: [{ tenantId: TENANT, contactId: CONTACT, recipient: 'Jane@Acme.com', subject: 'Hi', messageId: 'msg-1', metadata: { source: 'send' } }],
    }]);
  });

  it('one row per recipient, and no contact for a multi-recipient send', async () => {
    const { recordProviderSend } = await import('@/lib/email/send-record');
    await recordProviderSend({ tenantId: TENANT, contactId: CONTACT, to: ['a@x.com', 'b@x.com'], subject: 's', messageId: 'msg-2' });
    const rows = H.inserts[0]!.values as Array<Record<string, unknown>>;
    expect(rows.map((r) => r['recipient'])).toEqual(['a@x.com', 'b@x.com']);
    expect(rows.every((r) => r['contactId'] === null && r['messageId'] === 'msg-2')).toBe(true);
  });

  it('records nothing without a tenant or a message id', async () => {
    const { recordProviderSend } = await import('@/lib/email/send-record');
    expect(await recordProviderSend({ to: 'a@x.com', subject: 's', messageId: 'm' })).toBe(false);
    expect(await recordProviderSend({ tenantId: TENANT, to: 'a@x.com', subject: 's' })).toBe(false);
    expect(H.inserts).toEqual([]);
  });

  it('a failed insert is reported, never thrown', async () => {
    const { recordProviderSend } = await import('@/lib/email/send-record');
    H.failInsert = true;
    await expect(recordProviderSend({ tenantId: TENANT, to: 'a@x.com', subject: 's', messageId: 'm' })).resolves.toBe(false);
  });
});

describe('sendEmail records accepted Resend sends that name a tenant', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.RESEND_API_KEY = 're_test';
    process.env.UNSUBSCRIBE_SECRET = 'test-unsubscribe-secret-0123456789';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'resend-msg-9' }), { status: 200 })));
  });
  afterEach(() => {
    process.env = { ...env };
    vi.unstubAllGlobals();
  });

  it('with tenantId: the provider message id is recorded for the webhook', async () => {
    const { sendEmail } = await import('@/lib/email/service');
    const res = await sendEmail({ to: 'jane@acme.com', subject: 'Hi', html: '<p>x</p>', contactId: CONTACT, tenantId: TENANT });
    expect(res).toMatchObject({ success: true, messageId: 'resend-msg-9' });
    expect(H.inserts).toHaveLength(1);
    expect((H.inserts[0]!.values as Array<Record<string, unknown>>)[0]).toMatchObject({ tenantId: TENANT, contactId: CONTACT, messageId: 'resend-msg-9' });
  });

  it('without tenantId (platform mail): nothing is recorded', async () => {
    const { sendEmail } = await import('@/lib/email/service');
    await sendEmail({ to: 'jane@acme.com', subject: 'Reset', html: '<p>x</p>' });
    expect(H.inserts).toEqual([]);
  });

  it('a failed record does not fail the send', async () => {
    const { sendEmail } = await import('@/lib/email/service');
    H.failInsert = true;
    const res = await sendEmail({ to: 'jane@acme.com', subject: 'Hi', html: '<p>x</p>', tenantId: TENANT });
    expect(res.success).toBe(true);
  });
});

describe('the handlers match the contact email case-insensitively', () => {
  const scope = { kind: 'tenant' as const, tenantId: TENANT };
  const contactWheres = () => H.wheres.filter((w) => w.table === 'contacts').map((w) => dialect.sqlToQuery(w.where as SQL));

  it.each([
    ['hard bounce / complaint', async (m: typeof import('@/lib/email/resend-event-handlers')) => m.handleHardBounce(scope, 'jane@acme.com', 'email.bounced')],
    ['soft bounce', async (m: typeof import('@/lib/email/resend-event-handlers')) => m.handleSoftBounce(scope, 'jane@acme.com')],
    ['reply', async (m: typeof import('@/lib/email/resend-event-handlers')) => m.handleReply(scope, 'jane@acme.com')],
  ])('%s', async (_label, run) => {
    const mod = await import('@/lib/email/resend-event-handlers');
    await run(mod);
    const q = contactWheres()[0]!;
    expect(q.sql).toMatch(/lower\("contacts"\."email"\) = \$\d/);
    expect(q.sql).not.toMatch(/"contacts"\."email" = \$/);
    expect(q.sql).toContain('"contacts"."tenant_id" = $1');
    expect(q.params).toContain('jane@acme.com');
  });
});
