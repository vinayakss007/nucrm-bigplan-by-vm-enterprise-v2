/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #9 — seat limits could be passed: invite/send counted active members
 * only (no lock, pending invitations ignored), and accept-invite and
 * `POST /api/tenant/members` never checked. A 3-seat workspace with 2 members
 * could send 40 invitations and end with 42 seats.
 *
 * `admitSeat` (lib/usage/seats.ts) now decides inside each door's write
 * transaction, after taking the tenant row lock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { getTableName } from 'drizzle-orm';

const H = vi.hoisted(() => ({
  ops: [] as string[],
  max: 3 as number | null,
  active: 2,
  pending: 0,
  enforce: true,
  prior: null as null | { status: string },
  preReads: 0,
  inviterRole: 'admin',
}));

/** A transaction that answers the seat reads by table and records writes. */
function seatTx() {
  const select = (fields?: Record<string, unknown>) => {
    let table = '';
    let joined = false;
    const resolve = (): unknown[] => {
      if (table === 'tenants') return [{ maxUsers: H.max }];
      // finder3 #5: accept-invite re-reads the inviter's role (an admin here).
      if (table === 'tenant_members' && joined) return [{ roleSlug: H.inviterRole, permissions: {} }];
      if (table === 'tenant_members' && fields && 'n' in fields) return [{ n: H.active }];
      if (table === 'tenant_members') return H.prior ? [H.prior] : [];
      if (table === 'invitations') return [{ n: H.pending }];
      return [];
    };
    const c: Record<string, unknown> = {};
    c['from'] = (t: object) => { table = getTableName(t as never); H.ops.push(`select:${table}`); return c; };
    for (const k of ['innerJoin', 'where']) c[k] = () => c;
    c['leftJoin'] = () => { joined = true; return c; };
    c['limit'] = async () => resolve();
    c['then'] = (r: (v: unknown) => unknown, j: (e: unknown) => unknown) => Promise.resolve(resolve()).then(r, j);
    return c;
  };
  const write = (kind: string) => (t: object) => {
    const name = getTableName(t as never);
    const done = () => { H.ops.push(`${kind}:${name}`); return [{ id: `${name}-1`, token: 'tok' }]; };
    const c: Record<string, unknown> = {};
    for (const k of ['values', 'onConflictDoUpdate', 'set']) c[k] = () => c;
    c['returning'] = async () => done();
    c['where'] = () => c;
    c['then'] = (r: (v: unknown) => unknown) => Promise.resolve(done()).then(r);
    return c;
  };
  return {
    execute: async () => { H.ops.push('lock'); return []; },
    select,
    insert: write('insert'),
    update: write('update'),
    query: {
      users: { findFirst: async () => ({ email: 'new@acme.test', totpEnabled: false, isSuperAdmin: false }) },
      roles: { findFirst: async () => ({ id: 'role-rep', permissions: { 'contacts.view': true } }) },
    },
  };
}

vi.mock('@/drizzle/db', () => ({
  db: {
    transaction: async (cb: (tx: unknown) => unknown) => cb(seatTx()),
    // invite/send's pre-transaction reads: member check, then role lookup.
    select: () => {
      const c: Record<string, unknown> = {};
      for (const k of ['from', 'innerJoin', 'where']) c[k] = () => c;
      c['limit'] = async () => (H.preReads++ === 0 ? [] : [{ id: 'role-rep' }]);
      return c;
    },
    query: {
      users: { findFirst: async () => ({ email: 'admin@acme.test', fullName: 'Admin' }) },
      tenants: { findFirst: async () => ({ name: 'Acme', primaryColor: '#7c3aed' }) },
    },
  },
}));
vi.mock('@/lib/db/rls', () => ({
  NO_TENANT_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withSecurityContext: async (cb: (tx: unknown) => unknown) => cb(seatTx()),
  withTenantContext: async (_t: string, _u: string, cb: (tx: unknown) => unknown) => cb(seatTx()),
  withUserContext: async (_u: string, cb: (tx: unknown) => unknown) => cb({
    delete: () => ({ where: async () => undefined }),
    insert: () => ({ values: async () => undefined }),
  }),
}));
vi.mock('@/lib/usage/middleware', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/usage/middleware')>();
  return { ...actual, checkLimit: vi.fn(async () => null), limitsEnforce: () => H.enforce };
});
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return {
    ...actual,
    requireAuth: vi.fn(async () => ({
      userId: 'u-admin', tenantId: 't-1', roleSlug: 'admin', isAdmin: true, isSuperAdmin: false, permissions: {}, authMethod: 'jwt',
    })),
  };
});
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <F>(fn: F) => fn }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'session-token' }) }) }));
vi.mock('@/lib/auth/session', () => ({
  getCurrentUserForToken: vi.fn(async () => ({ id: 'u-invitee' })),
  createToken: vi.fn(async () => 'tok'),
  hashToken: vi.fn(async () => 'hash'),
  hashPassword: vi.fn(async () => 'pw-hash'),
  validatePassword: () => null,
  setSessionCookie: vi.fn(async () => undefined),
  clearSessionCookie: vi.fn(async () => undefined),
}));
vi.mock('@/lib/auth/two-factor-policy', () => ({ loginRequiresTwoFactorEnrollment: vi.fn(async () => false) }));
vi.mock('@/lib/db/portal-lookup-context', () => ({
  withPortalLookupContext: async () => ({
    id: 'inv-1', tenantId: 't-1', email: 'new@acme.test', roleSlug: 'sales_rep', invitedBy: 'u-admin', tenantName: 'Acme',
  }),
}));

import { admitSeat } from '@/lib/usage/seats';

beforeEach(() => {
  H.ops = [];
  H.inviterRole = 'admin';
  H.max = 3;
  H.active = 2;
  H.pending = 0;
  H.enforce = true;
  H.prior = null;
  H.preReads = 0;
});

const post = (url: string, body: Record<string, unknown>) => new NextRequest(`http://localhost${url}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

describe('admitSeat', () => {
  it('locks the tenant row before it counts', async () => {
    await admitSeat(seatTx() as never, 't-1', { countPendingInvites: true });
    expect(H.ops[0]).toBe('lock');
  });

  it('counts pending invitations when reserving a seat', async () => {
    H.pending = 1;
    expect(await admitSeat(seatTx() as never, 't-1', { countPendingInvites: true })).toEqual({ admitted: false, limit: 3, actual: 4 });
    H.pending = 0;
    expect(await admitSeat(seatTx() as never, 't-1', { countPendingInvites: true })).toEqual({ admitted: true });
  });

  it('accepting uses the reserved seat: only active members count', async () => {
    H.pending = 5;
    expect(await admitSeat(seatTx() as never, 't-1', { countPendingInvites: false })).toEqual({ admitted: true });
    H.active = 3;
    expect(await admitSeat(seatTx() as never, 't-1', { countPendingInvites: false })).toEqual({ admitted: false, limit: 3, actual: 4 });
  });

  it('null or negative max_users is unlimited', async () => {
    H.active = 100;
    for (const max of [null, -1]) {
      H.max = max;
      expect(await admitSeat(seatTx() as never, 't-1', { countPendingInvites: true })).toEqual({ admitted: true });
    }
  });
});

describe('POST /api/tenant/invite/send', () => {
  const send = async () => {
    const { POST } = await import('@/app/api/tenant/invite/send/route');
    const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(
      post('/api/tenant/invite/send', { email: 'new@acme.test', roleSlug: 'sales_rep' }));
    return { status: res.status, body: await res.json() };
  };

  it('2 members + 1 pending invitation in a 3-seat plan: the next invitation is 402, nothing written', async () => {
    H.pending = 1;
    const res = await send();
    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ kind: 'users', limit: 3, actual: 4 });
    expect(H.ops.filter((o) => o.startsWith('insert:'))).toEqual([]);
  });

  it('with a free seat the invitation is written', async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(H.ops).toContain('insert:invitations');
  });

  it('with enforcement off nothing is blocked', async () => {
    H.enforce = false;
    H.pending = 10;
    expect((await send()).status).toBe(200);
  });
});

describe('POST /api/auth/accept-invite', () => {
  const accept = async () => {
    const { POST } = await import('@/app/api/auth/accept-invite/route');
    const res = await POST(post('/api/auth/accept-invite', { token: 'invite-token' }));
    return { status: res.status, body: await res.json() };
  };

  it('a full workspace answers 402 and writes no membership', async () => {
    H.active = 3;
    const res = await accept();
    expect(res.status).toBe(402);
    expect(H.ops.filter((o) => o.startsWith('insert:') || o.startsWith('update:'))).toEqual([]);
  });

  it('with a free seat the membership is written', async () => {
    const res = await accept();
    expect(res.status).toBe(200);
    expect(H.ops).toContain('insert:tenant_members');
  });

  it('the role ceiling (finder3 #5) is checked before the seat: 403, no lock, no write', async () => {
    H.active = 3;
    H.inviterRole = 'viewer'; // holds none of the role's permissions
    const res = await accept();
    expect(res.status).toBe(403);
    expect(H.ops).not.toContain('lock');
    expect(H.ops.filter((o) => o.startsWith('insert:') || o.startsWith('update:'))).toEqual([]);
  });

  it('an already-active member re-accepting takes no new seat', async () => {
    H.active = 3;
    H.prior = { status: 'active' };
    expect((await accept()).status).toBe(200);
  });
});

describe('POST /api/tenant/members', () => {
  it('a full workspace answers 402 and creates neither user nor member', async () => {
    H.active = 3;
    const { POST } = await import('@/app/api/tenant/members/route');
    const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(post('/api/tenant/members', {
      email: 'new@acme.test', password: 'Correct-Horse-Battery-9!', full_name: 'New Person',
    }));
    expect(await res.json()).toMatchObject({ kind: 'users' });
    expect(res.status).toBe(402);
    expect(H.ops.filter((o) => o.startsWith('insert:'))).toEqual([]);
  });
});
