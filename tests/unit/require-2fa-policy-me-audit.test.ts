/**
 * #5303 (d), server half: /api/tenant/me reports whether the workspace's
 * "2FA required" policy applies to the caller and the grace deadline, for the
 * banner. tenantTwoFactorStatus reads the workspace requireAuth resolved, in
 * that tenant's context, and stamps a legacy policy's required_since there.
 * The field is advisory, so a failed read must not break /me.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({
  settings: undefined as unknown,
  user: { id: 'user-1', email: 'm@acme.test', totpEnabled: false, isSuperAdmin: false } as Record<string, unknown>,
  tenantCtx: [] as unknown[][],
  fail: false,
  ctx: { userId: 'user-1', tenantId: 'tenant-1', noWorkspace: false } as Record<string, unknown>,
}));

vi.mock('@/drizzle/db', () => {
  const b: Record<string, unknown> = {};
  for (const k of ['select', 'from', 'where']) b[k] = () => b;
  b.limit = async () => [H.user];
  return { db: b };
});
vi.mock('@/lib/db/rls', () => ({
  isMockClient: () => true,
  withUserContext: vi.fn(),
  withTenantContext: async (tenantId: string, userId: string, cb: (tx: unknown) => unknown) => {
    H.tenantCtx.push([tenantId, userId]);
    if (H.fail) throw new Error('db down');
    const b: Record<string, unknown> = {};
    for (const k of ['select', 'from', 'where']) b[k] = () => b;
    b.limit = async () => [{ settings: H.settings }];
    return cb(b);
  },
}));
vi.mock('@/lib/auth/middleware', () => ({ requireAuth: vi.fn(async () => ({ ...H.ctx, roleSlug: 'member', isAdmin: false, isSuperAdmin: false })) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

async function me() {
  const { GET } = await import('@/app/api/tenant/me/route');
  const res = await GET(new Request('http://localhost/api/tenant/me') as never);
  return res.json();
}

describe('/api/tenant/me two_factor_required(_by) (#5303 d)', () => {
  beforeEach(() => {
    H.user = { id: 'user-1', email: 'm@acme.test', totpEnabled: false, isSuperAdmin: false };
    H.tenantCtx = [];
    H.fail = false;
    H.ctx = { userId: 'user-1', tenantId: 'tenant-1', noWorkspace: false };
  });

  it('grace running: required with the deadline, read in the resolved tenant', async () => {
    H.settings = { login_policy: { two_factor: { enforcement: 'required', grace_period_days: 7, required_since: '2026-12-30T00:00:00.000Z' } } };
    const body = await me();
    expect(body).toMatchObject({ two_factor_required: true, two_factor_required_by: '2027-01-06T00:00:00.000Z' });
    expect(H.tenantCtx).toEqual([['tenant-1', 'user-1']]);
  });

  it('policy optional, TOTP user or super admin: not required, no tenant read for the exempt', async () => {
    H.settings = { login_policy: { two_factor: { enforcement: 'optional' } } };
    expect(await me()).toMatchObject({ two_factor_required: false, two_factor_required_by: null });
    H.tenantCtx = [];
    H.user = { ...H.user, totpEnabled: true };
    expect(await me()).toMatchObject({ two_factor_required: false });
    H.user = { ...H.user, totpEnabled: false, isSuperAdmin: true };
    expect(await me()).toMatchObject({ two_factor_required: false });
    expect(H.tenantCtx).toEqual([]);
  });

  it('no workspace: no lookup; a failed lookup still answers /me', async () => {
    H.ctx = { ...H.ctx, noWorkspace: true };
    expect(await me()).toMatchObject({ two_factor_required: false });
    expect(H.tenantCtx).toEqual([]);
    H.ctx = { ...H.ctx, noWorkspace: false };
    H.fail = true;
    expect(await me()).toMatchObject({ user_id: 'user-1', two_factor_required: false, two_factor_required_by: null });
  });
});
