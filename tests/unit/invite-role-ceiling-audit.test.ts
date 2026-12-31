/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #5 — the default `manager` role (via `team.invite`) could invite anyone,
 * itself included, as workspace admin, and bring back a member an admin removed.
 * Now invite/send (also the resend / role-edit path, which re-upserts the row)
 * and accept-invite apply a role ceiling: admin-level roles need a signed-in
 * admin, other roles need the inviter to hold every permission they grant.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { DEFAULT_ROLE_PERMISSIONS } from '@/lib/permissions/definitions';
import { inviteRoleCeilingDenial } from '@/lib/auth/invite-role-ceiling';

const H = vi.hoisted(() => ({
  ctx: {} as Record<string, unknown>,
  limitQueue: [] as unknown[][],
  inserted: 0,
  // accept-invite
  inviter: null as null | Record<string, unknown>,
  prior: null as null | Record<string, unknown>,
  acceptWrites: 0,
  invRole: 'admin',
  superInviter: false,
}));

const manager = () => ({
  userId: 'u-manager', tenantId: 't-1', roleSlug: 'manager', isAdmin: false, isSuperAdmin: false,
  permissions: DEFAULT_ROLE_PERMISSIONS['manager']!, authMethod: 'jwt' as const,
});

// ── invite/send harness ────────────────────────────────────────────────────
vi.mock('@/drizzle/db', () => {
  const db: Record<string, unknown> = {
    // finder3 #9: invite/send writes inside a transaction; same fake for both.
    transaction: async (cb: (tx: unknown) => unknown) => cb(db),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({ returning: async () => { H.inserted++; return [{ id: 'inv-1', token: 'tok' }]; } }),
      }),
    }),
    query: {
      users: { findFirst: async () => ({ email: 'mgr@acme.test', fullName: 'Mgr' }) },
      tenants: { findFirst: async () => ({ name: 'Acme', primaryColor: '#7c3aed' }) },
    },
    select: () => {
      const c: Record<string, unknown> = {};
      for (const k of ['from', 'innerJoin', 'where']) c[k] = () => c;
      c['limit'] = async () => (H.limitQueue.shift() ?? []);
      return c;
    },
  };
  return { db };
});
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn(async () => H.ctx) };
});
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));
// Seat admission (finder3 #9) is off here; seat-limit-enforcement-audit covers it.
vi.mock('@/lib/usage/middleware', () => ({
  checkLimit: vi.fn(async () => undefined),
  limitsEnforce: () => false,
  planLimitReachedResponse: vi.fn(),
}));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <F>(fn: F) => fn }));

// ── accept-invite harness ──────────────────────────────────────────────────
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'session-token' }) }) }));
vi.mock('@/lib/auth/session', () => ({
  getCurrentUserForToken: vi.fn(async () => ({ id: 'u-invitee' })),
  createToken: vi.fn(async () => 'tok'),
  hashToken: vi.fn(async () => 'hash'),
  setSessionCookie: vi.fn(async () => undefined),
  clearSessionCookie: vi.fn(async () => undefined),
}));
vi.mock('@/lib/auth/two-factor-policy', () => ({ loginRequiresTwoFactorEnrollment: vi.fn(async () => false) }));
vi.mock('@/lib/db/portal-lookup-context', () => ({
  withPortalLookupContext: async () => ({
    id: 'inv-1', tenantId: 't-1', email: 'new@acme.test', roleSlug: H.invRole, invitedBy: 'u-manager', tenantName: 'Acme',
  }),
}));
vi.mock('@/lib/db/rls', async () => {
  const { getTableName } = await vi.importActual<typeof import('drizzle-orm')>('drizzle-orm');
  const select = () => {
    let table = '';
    let joined = false;
    const c: Record<string, unknown> = {};
    c['from'] = (t: object) => { table = getTableName(t as never); return c; };
    c['leftJoin'] = () => { joined = true; return c; };
    c['where'] = () => c;
    c['limit'] = async () => {
      if (table === 'tenant_members' && joined) return H.inviter ? [H.inviter] : [];
      if (table === 'tenant_members') return H.prior ? [H.prior] : [];
      if (table === 'users') return H.superInviter ? [{ isSuperAdmin: true }] : [];
      return [];
    };
    c['then'] = (r: (v: unknown) => unknown) => Promise.resolve([{ count: 2 }]).then(r);
    return c;
  };
  const write = () => {
    const c: Record<string, unknown> = {};
    for (const k of ['values', 'onConflictDoUpdate', 'set']) c[k] = () => { H.acceptWrites++; return c; };
    c['where'] = async () => [];
    c['then'] = (r: (v: unknown) => unknown) => Promise.resolve([]).then(r);
    return c;
  };
  const tx = {
    query: {
      users: { findFirst: async () => ({ email: 'new@acme.test', totpEnabled: false, isSuperAdmin: false }) },
      roles: {
        findFirst: async () => ({
          id: 'role-x',
          permissions: H.invRole === 'admin' ? DEFAULT_ROLE_PERMISSIONS['admin'] : DEFAULT_ROLE_PERMISSIONS['sales_rep'],
        }),
      },
    },
    select, insert: write, update: write,
  };
  return {
    withTenantContext: async (_t: string, _u: string, cb: (t: unknown) => unknown) => cb(tx),
    withUserContext: async (_u: string, cb: (t: unknown) => unknown) => cb({
      delete: () => ({ where: async () => undefined }),
      insert: () => ({ values: async () => undefined }),
    }),
  };
});

beforeEach(() => {
  H.ctx = manager();
  H.limitQueue = [];
  H.inserted = 0;
  H.inviter = { roleSlug: 'manager', permissions: DEFAULT_ROLE_PERMISSIONS['manager'] };
  H.prior = null;
  H.acceptWrites = 0;
  H.invRole = 'admin';
  H.superInviter = false;
});

describe('inviteRoleCeilingDenial', () => {
  const admin = { roleSlug: 'admin', isAdmin: true, permissions: {}, authMethod: 'jwt' as const };
  const role = (slug: string) => ({ slug, permissions: DEFAULT_ROLE_PERMISSIONS[slug] });

  it('a manager cannot grant admin, or a role with permissions it lacks', () => {
    expect(inviteRoleCeilingDenial(manager(), role('admin'))).toMatch(/Only a workspace admin/);
    expect(inviteRoleCeilingDenial(manager(), { slug: 'custom', permissions: { all: true } })).toMatch(/Only a workspace admin/);
    expect(inviteRoleCeilingDenial(manager(), { slug: 'billing', permissions: { 'billing.manage': true } })).toMatch(/billing\.manage/);
  });

  it('a manager can still grant sales_rep, viewer and manager', () => {
    for (const slug of ['sales_rep', 'viewer', 'manager']) expect(inviteRoleCeilingDenial(manager(), role(slug))).toBeNull();
  });

  it('an admin can grant admin from a session, not from an API key', () => {
    expect(inviteRoleCeilingDenial(admin, role('admin'))).toBeNull();
    expect(inviteRoleCeilingDenial({ ...admin, authMethod: 'api_key' }, role('admin'))).toMatch(/API key/);
    expect(inviteRoleCeilingDenial({ ...admin, authMethod: 'api_key' }, role('sales_rep'))).toBeNull();
  });
});

async function send(roleSlug: string) {
  const { POST } = await import('@/app/api/tenant/invite/send/route');
  const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(new NextRequest('http://localhost/api/tenant/invite/send', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'new@acme.test', roleSlug }),
  }));
  return { status: res.status, body: await res.json() };
}

describe('POST /api/tenant/invite/send', () => {
  it('a manager sending roleSlug "admin" gets 403 and no invitation is written', async () => {
    H.limitQueue = [[], [{ id: 'role-admin', permissions: DEFAULT_ROLE_PERMISSIONS['admin'] }]];
    const res = await send('admin');
    expect(res.status).toBe(403);
    expect(H.inserted).toBe(0);
  });

  it('a manager inviting a sales_rep still succeeds', async () => {
    H.limitQueue = [[], [{ id: 'role-rep', permissions: DEFAULT_ROLE_PERMISSIONS['sales_rep'] }]];
    const res = await send('sales_rep');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(H.inserted).toBe(1);
  });

  it('an admin can invite an admin', async () => {
    H.ctx = { ...manager(), roleSlug: 'admin', isAdmin: true };
    H.limitQueue = [[], [{ id: 'role-admin', permissions: DEFAULT_ROLE_PERMISSIONS['admin'] }]];
    expect((await send('admin')).status).toBe(200);
  });
});

async function accept() {
  const { POST } = await import('@/app/api/auth/accept-invite/route');
  const res = await POST(new NextRequest('http://localhost/api/auth/accept-invite', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'invite-token' }),
  }));
  return { status: res.status, body: await res.json() };
}

describe('POST /api/auth/accept-invite re-checks the ceiling', () => {
  it('an admin invitation sent by a manager is refused at accept, with no membership written', async () => {
    const res = await accept();
    expect(res.status).toBe(403);
    expect(H.acceptWrites).toBe(0);
  });

  it('refused when the inviter is no longer a member', async () => {
    H.inviter = null;
    H.invRole = 'sales_rep';
    expect((await accept()).status).toBe(403);
    expect(H.acceptWrites).toBe(0);
  });

  it('a super admin who is not a member may still invite, at any role', async () => {
    // readInviterAuthority falls back to users.is_super_admin; the RLS side of
    // that read is in tests/integration/invite-rls-context-3182.test.ts.
    H.inviter = null;
    H.superInviter = true;
    expect((await accept()).status).toBe(200);
    expect(H.acceptWrites).toBeGreaterThan(0);
  });

  it('a manager cannot bring back a member an admin removed', async () => {
    H.invRole = 'sales_rep';
    H.prior = { status: 'removed' };
    const res = await accept();
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/removed/);
    expect(H.acceptWrites).toBe(0);
  });

  it('a manager\'s sales_rep invitation is accepted', async () => {
    H.invRole = 'sales_rep';
    const res = await accept();
    expect(res.status).toBe(200);
    expect(H.acceptWrites).toBeGreaterThan(0);
  });

  it('an admin\'s invitation can re-add a removed member as admin', async () => {
    H.inviter = { roleSlug: 'admin', permissions: {} };
    H.prior = { status: 'removed' };
    expect((await accept()).status).toBe(200);
  });
});
