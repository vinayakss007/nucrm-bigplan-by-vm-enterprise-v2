/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Synced mail is visible to its owner, admins and contact owners only
 * (finder4 #5).
 *
 * `GET /api/tenant/inbox` and `/inbox/[threadId]` returned every synced thread
 * and full message body to any `contacts.view` member, because RLS on
 * `email_threads` is tenant-wide. Reads, mark-read and replies now add
 * `inboxThreadScope(ctx)`: admins see everything, the member who connected the
 * mailbox sees its threads, everyone else sees threads linked to a contact they
 * may view (view_all, assigned/created, or a record grant). The SQL itself was
 * run against Postgres; here the routes are checked to apply it, answer 404
 * outside it, and still let a rep read and reply to their own contact's mail.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { getTableName, sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONTACT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MAILBOX = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const THREAD = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

const h = vi.hoisted(() => ({
  ctx: null as unknown,
  /** Rows each table's select resolves to. */
  rows: {} as Record<string, unknown[]>,
  /** WHERE clauses passed to selects, by table. */
  wheres: {} as Record<string, unknown[]>,
  grant: null as unknown,
  sent: [] as unknown[],
  inserted: [] as unknown[],
  updated: 0,
}));

vi.mock('@/drizzle/db', () => {
  const builder = (onWhere?: (w: unknown) => void, result?: () => unknown) => {
    let table = '';
    const b: Record<string, unknown> = {};
    b.from = (t: object) => { table = getTableName(t as never); return b; };
    b.leftJoin = () => b;
    b.where = (w: unknown) => { (h.wheres[table] ??= []).push(w); onWhere?.(w); return b; };
    b.orderBy = () => b;
    b.limit = () => b;
    b.set = () => b;
    b.values = (v: unknown) => { h.inserted.push(v); return b; };
    b.returning = () => b;
    b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
      Promise.resolve(result ? result() : (h.rows[table] ?? [])).then(ok, bad);
    return b;
  };
  const update = () => { h.updated += 1; return builder(undefined, () => [{ id: THREAD }]); };
  const db = {
    select: () => builder(),
    update,
    insert: () => builder(undefined, () => []),
    transaction: async (fn: (tx: unknown) => unknown) => fn({ insert: db.insert, update }),
  };
  return { db };
});
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: async () => h.ctx };
});
vi.mock('@/lib/rbac/record-scope', () => ({ getRecordGrantCondition: async () => h.grant }));
vi.mock('@/lib/email/service', () => ({
  sendEmail: async (args: unknown) => { h.sent.push(args); return { success: true }; },
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(() => Promise.resolve()) }));

const { inboxThreadScope, canManageMailbox, mailboxOwnerId } = await import('@/lib/email-sync/access');
const list = await import('@/app/api/tenant/inbox/route');
const thread = await import('@/app/api/tenant/inbox/[threadId]/route');

type Handler = (r: NextRequest, c: { params: Promise<{ threadId: string }> }) => Promise<Response>;
const params = { params: Promise.resolve({ threadId: THREAD }) };
const req = (method: string, body?: unknown) => new NextRequest(new URL(`http://localhost/api/tenant/inbox/${THREAD}`), {
  method,
  ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
});

const dialect = new PgDialect();
const render = (w: unknown) => dialect.sqlToQuery(w as SQL);

function role(perms: Record<string, boolean>, extra: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: ME, tenantId: TENANT, isAdmin: false, isSuperAdmin: false, roleSlug: 'sales_rep', permissions: perms, ...extra,
  } as unknown as AuthContext;
}
const REP = { 'contacts.view': true, 'contacts.edit': true, 'contacts.email': true };
const threadRow = { id: THREAD, tenantId: TENANT, mailboxId: MAILBOX, contactId: CONTACT, subject: 'Renewal' };

beforeEach(() => {
  h.ctx = role(REP);
  h.rows = {
    email_threads: [threadRow],
    email_messages: [{ direction: 'inbound', fromEmail: 'ada@example.test' }],
    contacts: [{ email: 'ada@example.test' }],
    integrations: [{ config: { emailAddress: 'boss@acme.test' } }],
  };
  h.wheres = {};
  h.grant = null;
  h.sent = [];
  h.inserted = [];
  h.updated = 0;
});

describe('inboxThreadScope', () => {
  it('admins and super admins get no extra filter', async () => {
    expect(await inboxThreadScope(role({}, { isAdmin: true }))).toBeUndefined();
    expect(await inboxThreadScope(role({}, { isSuperAdmin: true }))).toBeUndefined();
  });

  it('a rep sees their own mailbox, or threads linked to a contact assigned to or created by them', async () => {
    const { sql, params: p } = render(await inboxThreadScope(role(REP)));
    expect(sql).toContain(`"integrations"."config"->>'connectedBy' =`);
    expect(sql).toContain('"email_threads"."contact_id" IS NOT NULL');
    expect(sql).toContain('"contacts"."assigned_to" =');
    expect(sql).toContain('"contacts"."created_by" =');
    expect(sql).toContain('"contacts"."deleted_at" IS NULL');
    expect(p.filter((v) => v === ME)).toHaveLength(3);
    expect(p).toContain(TENANT);
  });

  it('contacts.view_all sees every linked thread but still not unlinked mail', async () => {
    const { sql } = render(await inboxThreadScope(role({ ...REP, 'contacts.view_all': true })));
    expect(sql).not.toContain('assigned_to');
    expect(sql).toContain('"email_threads"."contact_id" IS NOT NULL');
    expect(sql).toContain(`'connectedBy'`);
  });

  it('a record grant on contacts widens the contact rule', async () => {
    const { sql: base } = render(await inboxThreadScope(role(REP)));
    h.grant = sql`GRANT_MARKER`;
    const { sql: granted } = render(await inboxThreadScope(role(REP)));
    expect(base).not.toContain('GRANT_MARKER');
    expect(granted).toContain('GRANT_MARKER');
  });
});

describe('mailbox ownership helpers', () => {
  it('reads connectedBy only when it is a non-empty string', () => {
    expect(mailboxOwnerId({ connectedBy: ME })).toBe(ME);
    expect(mailboxOwnerId({ connectedBy: '' })).toBeNull();
    expect(mailboxOwnerId({})).toBeNull();
    expect(mailboxOwnerId(null)).toBeNull();
  });

  it('the owner or an admin may manage; others may not; a legacy row is admin-only', () => {
    const mine = { config: { connectedBy: ME }, isActive: true };
    const theirs = { config: { connectedBy: OTHER }, isActive: true };
    const legacy = { config: { emailAddress: 'x@acme.test' }, isActive: true };
    expect(canManageMailbox(role(REP), mine)).toBe(true);
    expect(canManageMailbox(role(REP), theirs)).toBe(false);
    expect(canManageMailbox(role(REP), legacy)).toBe(false);
    expect(canManageMailbox(role({}, { isAdmin: true }), theirs)).toBe(true);
    expect(canManageMailbox(role({}, { isAdmin: true }), legacy)).toBe(true);
    expect(canManageMailbox(role(REP), null)).toBe(true);
    expect(canManageMailbox(role(REP), { ...theirs, isActive: false })).toBe(true);
  });
});

describe('GET /api/tenant/inbox', () => {
  const get = () => (list.GET as (r: NextRequest) => Promise<Response>)(new NextRequest(new URL('http://localhost/api/tenant/inbox')));

  it('a rep list is filtered by the inbox scope and labelled "own"', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).scope).toBe('own');
    expect(render(h.wheres.email_threads[0]).sql).toContain(`'connectedBy'`);
  });

  it('an admin list is unfiltered and labelled "workspace"', async () => {
    h.ctx = role({}, { isAdmin: true });
    const res = await get();
    expect((await res.json()).scope).toBe('workspace');
    expect(render(h.wheres.email_threads[0]).sql).not.toContain('connectedBy');
  });

  it('still requires contacts.view', async () => {
    h.ctx = role({ 'contacts.email': true });
    expect((await get()).status).toBe(403);
  });
});

describe('/api/tenant/inbox/[threadId]', () => {
  it('a rep reads their own contact\'s thread, scoped, and is told they may reply', async () => {
    const res = await (thread.GET as Handler)(req('GET'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.thread.id).toBe(THREAD);
    expect(body.data.canReply).toBe(true);
    expect(render(h.wheres.email_threads[0]).sql).toContain('"contacts"."assigned_to" =');
  });

  it('a rep replies to their own contact\'s thread', async () => {
    const res = await (thread.POST as Handler)(req('POST', { body: 'Thanks, Ada' }), params);
    expect(res.status, await res.clone().text()).toBe(201);
    expect(h.sent).toHaveLength(1);
    expect((h.sent[0] as { to: string }).to).toBe('ada@example.test');
    expect(render(h.wheres.email_threads[0]).sql).toContain(`'connectedBy'`);
  });

  it('a thread outside the scope is a 404 on GET, PATCH and POST, and nothing is sent or marked', async () => {
    h.rows.email_threads = [];
    expect((await (thread.GET as Handler)(req('GET'), params)).status).toBe(404);
    expect((await (thread.PATCH as Handler)(req('PATCH'), params)).status).toBe(404);
    expect((await (thread.POST as Handler)(req('POST', { body: 'hi' }), params)).status).toBe(404);
    expect(h.sent).toHaveLength(0);
    expect(h.updated).toBe(0);
    expect(h.wheres.email_threads).toHaveLength(3);
    for (const w of h.wheres.email_threads) expect(render(w).sql).toContain(`'connectedBy'`);
  });

  it('mark-read applies the scope before updating', async () => {
    expect((await (thread.PATCH as Handler)(req('PATCH'), params)).status).toBe(200);
    expect(render(h.wheres.email_threads[0]).sql).toContain(`'connectedBy'`);
    expect(h.updated).toBe(2);
  });

  it('a reader without contacts.email is told canReply=false and the POST is refused', async () => {
    h.ctx = role({ 'contacts.view': true });
    const res = await (thread.GET as Handler)(req('GET'), params);
    expect((await res.json()).data.canReply).toBe(false);
    expect((await (thread.POST as Handler)(req('POST', { body: 'hi' }), params)).status).toBe(403);
  });
});
