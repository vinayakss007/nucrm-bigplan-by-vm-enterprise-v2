/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Found by a browser crawl as a sales rep (2026-12-31): Out of Office loads its
 * "Hand work to" picker from GET /api/tenant/members, which needs team.view, so a
 * default sales_rep could never choose a delegate. `?view=assignees` returns active
 * teammates' id and name only (the same list the contact and deal pages already render
 * server-side to every member); the full roster still needs team.view.
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { AuthContext } from '@/lib/auth/middleware';

const PERMISSION_MAP = { 'contacts.delete': true, 'billing.manage': true, 'team.manage_roles': true };

const TENANT = '11111111-1111-4111-8111-111111111111';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COLLEAGUE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';


function makeBuilder(rows: unknown[]) {
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  for (const m of ['from', 'innerJoin', 'leftJoin', 'where', 'orderBy', 'limit', 'offset', 'groupBy']) {
    builder[m] = chain;
  }
  builder['then'] = (resolve: (v: unknown) => unknown) => resolve(rows);
  return builder;
}

/**
 * Fake rows carry a sentinel per projected key (`leak-<key>`), derived from the
 * projection the route actually passed. `db.select()` with no argument means
 * "whole table", which the invitations query uses.
 */
function fakeRows(keys: string[] | null): Record<string, unknown>[] {
  const who = [ME, COLLEAGUE];
  return who.map((userId, i) => {
    if (!keys) {
      return { id: `inv-${i}`, tenantId: TENANT, email: `invited${i}@example.test`, roleSlug: 'member' };
    }
    const row: Record<string, unknown> = {};
    for (const key of keys) {
      row[key] = key === 'permissions' ? PERMISSION_MAP
        : key === 'userId' ? userId
        : key === 'tenantId' ? TENANT
        : key === 'email' ? `${who[i].slice(0, 8)}@example.test`
        : `leak-${key}`;
    }
    return row;
  });
}

const mockDb: Record<string, unknown> = {
  select: vi.fn((projection?: Record<string, unknown>) => {
    return makeBuilder(fakeRows(projection ? Object.keys(projection) : null));
  }),
};

vi.mock('@/drizzle/db', () => ({ db: mockDb }));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(), tenantMeta: () => ({}) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn() }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ hashPassword: vi.fn() }));
vi.mock('@/lib/cache/sessions', () => ({ deleteUserSessions: vi.fn() }));
vi.mock('@/lib/db/rls', () => ({ withSecurityContext: <T>(fn: () => Promise<T>) => fn() }));
vi.mock('server-only', () => ({}));

const { requireAuth } = await import('@/lib/auth/middleware');
const route = await import('@/app/api/tenant/members/route');

function ctx(admin: boolean): AuthContext {
  return {
    userId: ME, tenantId: TENANT, roleSlug: admin ? 'admin' : 'member',
    permissions: admin ? { all: true } : { 'contacts.view': true, 'team.view': true },
    isAdmin: admin, isSuperAdmin: false,
  } as unknown as AuthContext;
}

async function list(admin = false, query = '', perms?: Record<string, boolean>) {
  const c = ctx(admin);
  if (perms) c.permissions = perms;
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue(c);
  const res = await (route.GET as (r: NextRequest) => Promise<Response>)(
    new NextRequest(new URL(`http://localhost:3000/api/tenant/members${query}`), {
      headers: { 'x-forwarded-for': '127.0.0.1' },
    }),
  );
  const text = await res.text();
  return { res, text, json: JSON.parse(text) as Record<string, unknown> };
}


const REP = { 'contacts.view': true, 'deals.view': true };

describe('GET /api/tenant/members?view=assignees', () => {
  it('answers a member without team.view', async () => {
    const { res, json } = await list(false, '?view=assignees', REP);
    expect(res.status).toBe(200);
    expect((json['data'] as unknown[]).length).toBe(2);
  });

  it('returns only userId and fullName: no email, role, counts or invitations', async () => {
    const { json } = await list(false, '?view=assignees', REP);
    for (const row of json['data'] as Record<string, unknown>[]) {
      expect(Object.keys(row).sort()).toEqual(['fullName', 'userId']);
    }
    expect(json).not.toHaveProperty('invitations');
  });

  it('the full roster still needs team.view', async () => {
    const { res } = await list(false, '', REP);
    expect(res.status).toBe(403);
  });
});
