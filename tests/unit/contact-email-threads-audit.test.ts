/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Flow review finding 4: a contact's synced email threads reach the contact
 * page through GET /api/tenant/contacts/[id]/email-threads.
 *
 * Pins: a caller who may not open the contact (GET /contacts/[id] rule: view_all,
 * assigned/created, or a read grant) gets 404 and no thread read; a permitted
 * caller gets that contact's threads with the inbox scope (`inboxThreadScope`)
 * applied on top; `mailboxConnected` reflects an active mailbox integration.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { getTableName, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONTACT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const THREAD = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

const h = vi.hoisted(() => ({
  ctx: null as unknown,
  rows: {} as Record<string, unknown[]>,
  wheres: {} as Record<string, unknown[]>,
  hasGrant: false,
  bound: 0,
}));

vi.mock('@/lib/db', () => {
  const builder = () => {
    let table = '';
    const b: Record<string, unknown> = {};
    b.from = (t: object) => { table = getTableName(t as never); return b; };
    b.leftJoin = () => b;
    b.where = (w: unknown) => { (h.wheres[table] ??= []).push(w); return b; };
    b.orderBy = () => b;
    b.limit = () => b;
    b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
      Promise.resolve(h.rows[table] ?? []).then(ok, bad);
    return b;
  };
  const db = { select: () => builder() };
  return { db, withTenantDb: (_t: string, _u: string, fn: (tdb: unknown) => unknown) => { h.bound += 1; return fn(db); } };
});
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: async () => h.ctx };
});
vi.mock('@/lib/rbac/record-scope', () => ({
  getRecordGrantCondition: async () => null,
  hasRecordGrant: async () => h.hasGrant,
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(() => Promise.resolve()) }));

const { GET } = await import('@/app/api/tenant/contacts/[id]/email-threads/route');

const dialect = new PgDialect();
const render = (w: unknown) => dialect.sqlToQuery(w as SQL);
const call = (id = CONTACT) => GET(
  new NextRequest(new URL(`http://localhost/api/tenant/contacts/${id}/email-threads`)),
  { params: Promise.resolve({ id }) },
);

function role(perms: Record<string, boolean>, extra: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: ME, tenantId: TENANT, isAdmin: false, isSuperAdmin: false, roleSlug: 'sales_rep', permissions: perms, ...extra,
  } as unknown as AuthContext;
}
const REP = { 'contacts.view': true };
const THREAD_ROW = { id: THREAD, subject: 'Renewal', lastMessageAt: null, messageCount: 2, unreadCount: 1 };

beforeEach(() => {
  h.ctx = role(REP);
  h.rows = {
    contacts: [{ id: CONTACT, assignedTo: ME, createdBy: OTHER }],
    email_threads: [THREAD_ROW],
    integrations: [{ id: 'mailbox' }],
  };
  h.wheres = {};
  h.hasGrant = false;
  h.bound = 0;
});

describe('GET /api/tenant/contacts/[id]/email-threads', () => {
  it("lists a rep's own contact's threads, filtered by contact and the inbox scope", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ data: [THREAD_ROW], mailboxConnected: true });
    // Every read goes through the tenant-bound client (#3405).
    expect(h.bound).toBe(2);

    const where = render(h.wheres.email_threads![0]);
    expect(where.params).toContain(CONTACT);
    // inboxThreadScope for a non-admin: own mailbox or a visible contact.
    expect(where.sql).toContain("->>'connectedBy'");
    expect(where.params).toContain(ME);
  });

  it("answers 404 for another rep's contact and reads no threads", async () => {
    h.rows.contacts = [{ id: CONTACT, assignedTo: OTHER, createdBy: OTHER }];
    const res = await call();
    expect(res.status).toBe(404);
    expect(h.wheres.email_threads).toBeUndefined();
  });

  it('a read grant on the contact opens it, as on GET /contacts/[id]', async () => {
    h.rows.contacts = [{ id: CONTACT, assignedTo: OTHER, createdBy: OTHER }];
    h.hasGrant = true;
    expect((await call()).status).toBe(200);
  });

  it('contacts.view_all opens any contact of the tenant', async () => {
    h.ctx = role({ ...REP, 'contacts.view_all': true });
    h.rows.contacts = [{ id: CONTACT, assignedTo: OTHER, createdBy: OTHER }];
    expect((await call()).status).toBe(200);
  });

  it('admins still get the contact filter, with no inbox restriction', async () => {
    h.ctx = role({}, { isAdmin: true });
    h.rows.contacts = [{ id: CONTACT, assignedTo: OTHER, createdBy: OTHER }];
    expect((await call()).status).toBe(200);
    const where = render(h.wheres.email_threads![0]);
    expect(where.params).toContain(CONTACT);
    expect(where.sql).not.toContain('connectedBy');
  });

  it('an unknown or deleted contact and a malformed id answer 404', async () => {
    h.rows.contacts = [];
    expect((await call()).status).toBe(404);
    expect((await call('not-an-id')).status).toBe(404);
  });

  it('a member without contacts.view is refused', async () => {
    h.ctx = role({});
    expect((await call()).status).toBe(403);
  });

  it('reports no mailbox when no active mailbox integration exists', async () => {
    h.rows.integrations = [];
    h.rows.email_threads = [];
    const body = await (await call()).json();
    expect(body).toEqual({ data: [], mailboxConnected: false });
  });
});
