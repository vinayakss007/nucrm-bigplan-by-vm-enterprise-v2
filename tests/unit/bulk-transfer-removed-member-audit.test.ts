/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Bulk transfer works from a member who has left (#5403).
 *
 * `POST /api/tenant/admin/bulk-transfer` (and the GET preview) required the
 * from-user to be an `active` member, so once a teammate was removed
 * (`status = 'removed'`) or suspended, their records could no longer be moved
 * and the route answered 404. The from-user now only needs a membership row
 * in this workspace, of any status; the to-user must still be active.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LEAVER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const HEIR = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const STRANGER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const h = vi.hoisted(() => ({
  /** tenant_members rows in TENANT, by user id. */
  members: {} as Record<string, string>,
  updates: 0,
}));

const dialect = new PgDialect();

vi.mock('@/drizzle/db', () => {
  const select = () => {
    let cond: SQL | undefined;
    let table = '';
    const b: Record<string, unknown> = {};
    b.from = (t: { [k: symbol]: unknown }) => {
      table = String(t[Symbol.for('drizzle:Name')]);
      return b;
    };
    b.where = (c: SQL) => { cond = c; return b; };
    // A tiny evaluator for the membership lookup: match the user id and, when
    // the query filters on status, the status too.
    b.limit = async () => {
      if (table !== 'tenant_members' || !cond) return [];
      const q = dialect.sqlToQuery(cond);
      if (!q.params.includes(TENANT)) return [];
      const user = Object.keys(h.members).find((u) => q.params.includes(u));
      if (!user) return [];
      if (q.sql.includes('"tenant_members"."status" = ') && !q.params.includes(h.members[user])) return [];
      return [{ id: `m-${user}` }];
    };
    // countOwned: `select(...).from(t).where(...)` is awaited directly.
    b.then = (res: (v: unknown) => unknown) => res([{ c: 2 }]);
    return b;
  };
  const tx = {
    update: () => ({ set: () => ({ where: async () => { h.updates += 1; return { rowCount: 2 }; } }) }),
  };
  return { db: { select, transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } };
});
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ userId: ADMIN, tenantId: TENANT, isAdmin: true, isSuperAdmin: false, permissions: {} }),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/audit', () => ({ logAudit: async () => undefined }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(() => Promise.resolve()), tenantMeta: () => ({}) }));

const { GET, POST } = await import('@/app/api/tenant/admin/bulk-transfer/route');
type Handler = (r: NextRequest) => Promise<Response>;

const transfer = (from: string, to: string) =>
  (POST as Handler)(new NextRequest(new URL('http://localhost/api/tenant/admin/bulk-transfer'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from_user_id: from, to_user_id: to, resources: ['leads', 'contacts'] }),
  }));
const preview = (from: string) =>
  (GET as Handler)(new NextRequest(new URL(`http://localhost/api/tenant/admin/bulk-transfer?from_user_id=${from}`)));

beforeEach(() => {
  h.members = { [ADMIN]: 'active', [LEAVER]: 'removed', [HEIR]: 'active' };
  h.updates = 0;
});

describe('bulk transfer from a removed member (#5403)', () => {
  it.each(['removed', 'suspended', 'active'])('moves records from a %s member to an active one', async (status) => {
    h.members[LEAVER] = status;
    const res = await transfer(LEAVER, HEIR);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, total: 4 });
    expect(h.updates).toBe(2);
  });

  it('the preview counts a removed member too', async () => {
    const res = await preview(LEAVER);
    expect(res.status).toBe(200);
    expect((await res.json()).total).toBe(10);
  });

  it('a user who was never in the workspace is still a 404', async () => {
    expect((await transfer(STRANGER, HEIR)).status).toBe(404);
    expect((await preview(STRANGER)).status).toBe(404);
    expect(h.updates).toBe(0);
  });

  it.each(['removed', 'suspended'])('the to-user must be active: a %s to-user is a 404', async (status) => {
    h.members[HEIR] = status;
    const res = await transfer(LEAVER, HEIR);
    expect(res.status).toBe(404);
    expect((await res.json()).error.message).toMatch(/to_user is not an active member/);
    expect(h.updates).toBe(0);
  });

  it('a to-user outside the workspace is a 404', async () => {
    expect((await transfer(LEAVER, STRANGER)).status).toBe(404);
    expect(h.updates).toBe(0);
  });
});
