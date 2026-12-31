/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * finder3 #6: workflow and rule-engine `send_email` mailed unsubscribed and
 * do-not-contact contacts, with no unsubscribe link or List-Unsubscribe header.
 *
 * - checkEmailRecipient (lib/email/suppression.ts): the opt-out rule bulk email
 *   and sequences apply (#1120), matched by trigger contact and lower(email).
 * - executeActionNode: a suppressed recipient queues nothing; mail to a contact
 *   carries the footer link and the contactId.
 * - sendDeferred: re-checks at delivery and passes contactId to sendEmail.
 * The rule-engine side is covered in automation-engine-actions.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const H = vi.hoisted(() => ({
  sendEmail: vi.fn(async () => ({ success: true })),
  queueOutboxRow: vi.fn(async () => 'outbox-1'),
  check: null as null | ((...a: unknown[]) => Promise<unknown>),
}));

vi.mock('@/lib/email/service', () => ({
  sendEmail: H.sendEmail,
  unsubscribeUrl: (id: string) => `https://app.test/api/unsubscribe?contact=${id}`,
}));
vi.mock('@/lib/automation/workflow-outbox', () => ({
  queueOutboxRow: H.queueOutboxRow,
  claimOutboxRow: vi.fn(),
  completeOutboxRow: vi.fn(),
}));
vi.mock('@/lib/db/tenant-client', () => ({
  withTenantDb: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn({ tag: 'tenant-db' }),
}));
vi.mock('@/lib/email/suppression', async (orig) => {
  const real = await orig<typeof import('@/lib/email/suppression')>();
  return {
    ...real,
    checkEmailRecipient: (...a: unknown[]) =>
      H.check ? H.check(...a) : (real.checkEmailRecipient as (...x: unknown[]) => Promise<unknown>)(...a),
  };
});

const TENANT = 't-1';
const dialect = new PgDialect();

/** A reader that records the WHERE and answers with `rows`. */
function reader(rows: Array<Record<string, unknown>>) {
  const seen: { where?: unknown } = {};
  const db = {
    select: () => ({
      from: () => ({
        where: (w: unknown) => {
          seen.where = w;
          return { limit: async () => rows };
        },
      }),
    }),
  };
  return { db: db as never, seen };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 'c-1', email: 'Ada@Example.com', deletedAt: null, doNotContact: false, unsubscribed: false, ...over,
});

beforeEach(() => {
  H.sendEmail.mockClear();
  H.queueOutboxRow.mockClear();
  H.check = null;
});

describe('checkEmailRecipient', () => {
  it('suppresses an unsubscribed contact', async () => {
    const { checkEmailRecipient } = await import('@/lib/email/suppression');
    const r = await checkEmailRecipient(reader([row({ unsubscribed: true })]).db, TENANT, 'ada@example.com', 'c-1');
    expect(r).toEqual({ kind: 'suppressed', reason: 'unsubscribed', contactId: 'c-1' });
  });

  it('suppresses a do-not-contact contact matched only by address, case-insensitively', async () => {
    const { checkEmailRecipient } = await import('@/lib/email/suppression');
    const r = await checkEmailRecipient(reader([row({ id: 'c-9', doNotContact: true })]).db, TENANT, ' ADA@example.COM ');
    expect(r).toEqual({ kind: 'suppressed', reason: 'do_not_contact', contactId: 'c-9' });
  });

  it('suppresses the trigger contact once deleted', async () => {
    const { checkEmailRecipient } = await import('@/lib/email/suppression');
    const r = await checkEmailRecipient(reader([row({ deletedAt: new Date() })]).db, TENANT, 'ada@example.com', 'c-1');
    expect(r).toMatchObject({ kind: 'suppressed', reason: 'deleted' });
  });

  it('a duplicate row that opted out suppresses the address', async () => {
    const { checkEmailRecipient } = await import('@/lib/email/suppression');
    const r = await checkEmailRecipient(reader([row(), row({ id: 'c-2', unsubscribed: true })]).db, TENANT, 'ada@example.com', 'c-1');
    expect(r).toMatchObject({ kind: 'suppressed', contactId: 'c-2' });
  });

  it('returns the trigger contact when it is the mailable recipient', async () => {
    const { checkEmailRecipient } = await import('@/lib/email/suppression');
    const r = await checkEmailRecipient(reader([row({ id: 'c-0' }), row()]).db, TENANT, 'ada@example.com', 'c-1');
    expect(r).toEqual({ kind: 'contact', contactId: 'c-1' });
  });

  it('an address that is no contact is a notification', async () => {
    const { checkEmailRecipient } = await import('@/lib/email/suppression');
    // The trigger contact is returned by id, but the mail goes elsewhere (a workspace user).
    const r = await checkEmailRecipient(reader([row()]).db, TENANT, 'owner@agency.com', 'c-1');
    expect(r).toEqual({ kind: 'not_contact' });
  });

  it('scopes the lookup to the tenant and compares lower(email)', async () => {
    const { checkEmailRecipient } = await import('@/lib/email/suppression');
    const { db, seen } = reader([]);
    await checkEmailRecipient(db, TENANT, 'Ada@Example.com', 'c-1');
    const q = dialect.sqlToQuery(seen.where as SQL);
    expect(q.sql).toContain('"contacts"."tenant_id" = $1');
    expect(q.sql).toMatch(/lower\("contacts"\."email"\) = \$\d/);
    expect(q.params).toContain('ada@example.com');
    expect(q.params).toContain(TENANT);
  });
});

function fakeTx() {
  const inserts: Array<Record<string, unknown>> = [];
  const tx = {
    insert: () => ({ values: async (v: Record<string, unknown>) => { inserts.push(v); } }),
  };
  return { tx: tx as never, inserts };
}

async function runSendEmail(ctx: Record<string, unknown>, data: Record<string, unknown> = { subject: 'Hi', body: 'Hello' }) {
  const { executeActionNode } = await import('@/lib/automation/workflow-action-node');
  const { tx, inserts } = fakeTx();
  const outbox: unknown[] = [];
  const failures: string[] = [];
  await executeActionNode(tx, 'send_email', data, 'exec-1', TENANT, 'u-1', ctx, failures, false, outbox as never);
  return { inserts, outbox: outbox as Array<{ payload: Record<string, unknown> }>, failures };
}

describe('workflow send_email (executeActionNode)', () => {
  it('queues nothing for an opted-out contact and logs the skip', async () => {
    H.check = async () => ({ kind: 'suppressed', reason: 'unsubscribed', contactId: 'c-1' });
    const { inserts, outbox, failures } = await runSendEmail({ email: 'ada@example.com', contact_id: 'c-1' });
    expect(outbox).toHaveLength(0);
    expect(H.queueOutboxRow).not.toHaveBeenCalled();
    expect(failures).toEqual([]);
    expect(inserts.some((i) => String(i['message']).includes('skipped') && String(i['message']).includes('unsubscribed'))).toBe(true);
    expect(inserts.find((i) => 'status' in i)?.['status']).toBe('skipped');
  });

  it('mail to a contact carries the unsubscribe link and contactId', async () => {
    H.check = async () => ({ kind: 'contact', contactId: 'c-1' });
    const { outbox } = await runSendEmail({ email: 'ada@example.com', contact_id: 'c-1' });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.payload).toMatchObject({ actionType: 'send_email', to: 'ada@example.com', contactId: 'c-1', tenantId: TENANT });
    expect(String(outbox[0]!.payload['html'])).toContain('https://app.test/api/unsubscribe?contact=c-1');
  });

  it('a notification to a non-contact is sent as before', async () => {
    H.check = async () => ({ kind: 'not_contact' });
    const { outbox } = await runSendEmail({ contact_id: 'c-1' }, { to: 'owner@agency.com', subject: 'New lead', body: 'x' });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.payload['contactId']).toBeUndefined();
    expect(String(outbox[0]!.payload['html'])).not.toContain('Unsubscribe');
  });
});

describe('workflow send_email delivery (sendDeferred)', () => {
  it('re-checks the opt-out and does not send to a contact who opted out after queueing', async () => {
    const { sendDeferred } = await import('@/lib/automation/workflow-action-node');
    H.check = async () => ({ kind: 'suppressed', reason: 'do_not_contact', contactId: 'c-1' });
    await expect(sendDeferred({ actionType: 'send_email', to: 'a@x.com', subject: 's', html: 'h', contactId: 'c-1', tenantId: TENANT }))
      .rejects.toThrow(/do-not-contact/);
    expect(H.sendEmail).not.toHaveBeenCalled();
  });

  it('passes contactId so sendEmail adds List-Unsubscribe headers', async () => {
    const { sendDeferred } = await import('@/lib/automation/workflow-action-node');
    H.check = async () => ({ kind: 'contact', contactId: 'c-1' });
    await sendDeferred({ actionType: 'send_email', to: 'a@x.com', subject: 's', html: 'h', contactId: 'c-1', tenantId: TENANT });
    // tenantId too, so the send is recorded for bounce attribution (send-record.ts).
    expect(H.sendEmail).toHaveBeenCalledWith({ to: 'a@x.com', subject: 's', html: 'h', tenantId: TENANT, contactId: 'c-1' });
  });

  it('an older outbox row without contactId is sent unchanged', async () => {
    const { sendDeferred } = await import('@/lib/automation/workflow-action-node');
    const check = vi.fn();
    H.check = check;
    await sendDeferred({ actionType: 'send_email', to: 'a@x.com', subject: 's', html: 'h' });
    expect(check).not.toHaveBeenCalled();
    expect(H.sendEmail).toHaveBeenCalledWith({ to: 'a@x.com', subject: 's', html: 'h' });
  });
});
