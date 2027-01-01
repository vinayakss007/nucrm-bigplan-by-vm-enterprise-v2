/**
 * #5303 (b): accepting an invitation is how a signed-in user moves into
 * another workspace (it sets users.last_tenant_id, which requireAuth follows).
 * The full session they arrived with used to keep working there even when
 * that workspace requires 2FA and they have none. Now the route makes the
 * sign-in decision (loginRequiresTwoFactorEnrollment) after the membership is
 * committed and, when it says enroll, swaps the session for the
 * enrollment-only one. A failed policy read ends the session (fail closed).
 * (The other last_tenant_id writers are super-admin only, or create a new
 * workspace that has no policy yet.)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const H = vi.hoisted(() => ({
  user: { email: 'member@acme.test', totpEnabled: false, isSuperAdmin: false } as Record<string, unknown>,
  enroll: false as boolean | Error,
  policyArgs: [] as unknown[],
  deleted: 0,
  inserted: [] as Record<string, unknown>[],
  cookieSet: [] as { token: string; days?: number }[],
  cleared: 0,
  order: [] as string[],
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'full-token' }) }),
}));
vi.mock('@/lib/auth/session', () => ({
  getCurrentUserForToken: vi.fn(async () => ({ id: 'user-1' })),
  createToken: vi.fn(async (_id: string, days?: number, scope?: string) => `token:${days}:${scope ?? 'full'}`),
  hashToken: vi.fn(async (t: string) => `hash(${t})`),
  setSessionCookie: vi.fn(async (token: string, days?: number) => { H.cookieSet.push({ token, days }); }),
  clearSessionCookie: vi.fn(async () => { H.cleared++; }),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/db/portal-lookup-context', () => ({
  withPortalLookupContext: async () => ({
    id: 'inv-1', tenantId: 'tenant-2', email: 'member@acme.test', roleSlug: 'sales_rep', invitedBy: 'admin-1', tenantName: 'Acme',
  }),
}));
vi.mock('@/lib/auth/two-factor-policy', () => ({
  loginRequiresTwoFactorEnrollment: vi.fn(async (u: unknown) => {
    H.order.push('policy');
    H.policyArgs.push(u);
    if (H.enroll instanceof Error) throw H.enroll;
    return H.enroll;
  }),
}));
vi.mock('@/lib/db/rls', () => {
  const chain = () => {
    const c: Record<string, unknown> = {};
    for (const k of ['values', 'onConflictDoUpdate', 'set', 'from', 'leftJoin']) c[k] = () => c;
    // finder3 #5 and #9: accept also reads the inviter's membership (an admin) and
    // the invitee's prior membership (active: not removed, and takes no new seat)
    // through `.where().limit()`.
    c.where = () => {
      const rows = [{ count: 3, roleSlug: 'admin', permissions: {}, status: 'active' }];
      return Object.assign(Promise.resolve(rows), { limit: async () => rows });
    };
    return c;
  };
  const tenantTx = {
    query: {
      users: { findFirst: async () => H.user },
      roles: { findFirst: async () => ({ id: 'role-1' }) },
    },
    insert: chain, update: chain, select: chain,
  };
  return {
    NO_TENANT_SENTINEL: '00000000-0000-0000-0000-000000000000',
    withTenantContext: async (_t: string, _u: string, cb: (tx: unknown) => unknown) => {
      const out = await cb(tenantTx);
      H.order.push('membership-committed');
      return out;
    },
    withUserContext: async (_u: string, cb: (tx: unknown) => unknown) => cb({
      delete: () => ({ where: async () => { H.deleted++; } }),
      insert: () => ({ values: async (row: Record<string, unknown>) => { H.inserted.push(row); } }),
    }),
  };
});

async function accept() {
  const { POST } = await import('@/app/api/auth/accept-invite/route');
  return POST(new Request('http://localhost/api/auth/accept-invite', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'invite-token' }),
  }) as never);
}

describe('accepting an invite into a 2FA-required workspace (#5303 b)', () => {
  beforeEach(() => {
    H.user = { email: 'member@acme.test', totpEnabled: false, isSuperAdmin: false };
    H.enroll = false;
    H.policyArgs = [];
    H.deleted = 0;
    H.inserted = [];
    H.cookieSet = [];
    H.cleared = 0;
    H.order = [];
  });

  it('enroll: the full session is replaced by an enrollment-only one-day session', async () => {
    H.enroll = true;
    const res = await accept();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tenant_name: 'Acme', requires_2fa_enrollment: true, redirect: '/auth/two-factor-setup' });
    expect(H.order).toEqual(['membership-committed', 'policy']);
    expect(H.policyArgs[0]).toEqual({ id: 'user-1', totpEnabled: false, isSuperAdmin: false });
    expect(H.deleted).toBe(1);
    expect(H.inserted).toHaveLength(1);
    expect(H.inserted[0]).toMatchObject({ userId: 'user-1', tokenHash: 'hash(token:1:two_factor_enrollment)' });
    expect((H.inserted[0]!['expiresAt'] as Date).getTime() - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    expect(H.cookieSet).toEqual([{ token: 'token:1:two_factor_enrollment', days: 1 }]);
  });

  it('no enrollment needed (policy off, grace running, TOTP user): session untouched', async () => {
    H.user = { ...H.user, totpEnabled: true };
    const res = await accept();
    expect(await res.json()).toEqual({ ok: true, tenant_name: 'Acme' });
    expect(H.policyArgs[0]).toMatchObject({ totpEnabled: true });
    expect(H.deleted).toBe(0);
    expect(H.inserted).toEqual([]);
    expect(H.cookieSet).toEqual([]);
  });

  it('a failed policy read ends the session instead of leaving it full', async () => {
    H.enroll = new Error('db down');
    const res = await accept();
    expect(res.status).toBe(500);
    expect(H.deleted).toBe(1);
    expect(H.cleared).toBe(1);
    expect(H.inserted).toEqual([]);
  });

  it('the invite page sends an enrolling user to the setup page', () => {
    const page = readFileSync('app/auth/invite/page.tsx', 'utf8');
    expect(page).toMatch(/requires_2fa_enrollment[\s\S]{0,200}router\.push\('\/auth\/two-factor-setup'\)/);
  });
});
