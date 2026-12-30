/**
 * #5303 (c): Settings > Login & Security offers "Off: users cannot enable
 * 2FA", but the setup/enable endpoints ignored it. Under enforcement 'off'
 * they now answer 403 TWO_FACTOR_DISABLED_BY_POLICY (twoFactorEnableRefusal).
 *
 * Decision on existing TOTP users: turning the policy off does not strip
 * anyone's second factor. They keep signing in with password + code, and the
 * disable and backup-code endpoints stay open (disabling moves them toward
 * the policy; blocking it would trap them). Super admins are outside tenant
 * policy, as at sign-in.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const H = vi.hoisted(() => ({
  settings: undefined as unknown,
  ctx: { userId: 'user-1', tenantId: 'tenant-1', isSuperAdmin: false, user: { email: 'm@acme.test' } } as Record<string, unknown>,
  userReads: 0,
  tenantCtx: [] as unknown[][],
}));

vi.mock('@/drizzle/db', () => {
  const select = (fields: Record<string, unknown> = {}) => {
    const b: Record<string, unknown> = {};
    for (const k of ['from', 'where']) b[k] = () => b;
    b.limit = async () => {
      expect(fields).not.toHaveProperty('settings');
      H.userReads++;
      return [{ totpEnabled: false }];
    };
    return b;
  };
  return { db: { select, update: () => ({ set: () => ({ where: async () => [] }) }) } };
});
vi.mock('@/lib/db/rls', () => ({
  isMockClient: () => true,
  withUserContext: vi.fn(),
  withTenantContext: async (tenantId: string, userId: string, cb: (tx: unknown) => unknown) => {
    H.tenantCtx.push([tenantId, userId]);
    const b: Record<string, unknown> = {};
    for (const k of ['select', 'from', 'where']) b[k] = () => b;
    b.limit = async () => (H.settings === undefined ? [] : [{ settings: H.settings }]);
    return cb(b);
  },
}));
vi.mock('@/lib/auth/middleware', () => ({ requireAuth: vi.fn(async () => H.ctx) }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

const policy = (enforcement: string) => ({ login_policy: { two_factor: { enforcement } } });
const req = (url: string, body?: unknown) => new Request(url, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
}) as never;

describe('two-factor policy "off" blocks setting up TOTP (#5303 c)', () => {
  beforeEach(() => {
    H.settings = undefined;
    H.ctx = { userId: 'user-1', tenantId: 'tenant-1', isSuperAdmin: false, user: { email: 'm@acme.test' } };
    H.userReads = 0;
    H.tenantCtx = [];
  });

  it('twoFactorEnableRefusal: 403 with a clear code only for "off"', async () => {
    const { twoFactorEnableRefusal } = await import('@/lib/auth/two-factor-policy');
    H.settings = policy('off');
    const res = await twoFactorEnableRefusal({ tenantId: 'tenant-1', userId: 'user-1' });
    expect(res?.status).toBe(403);
    expect(await res!.json()).toEqual({
      ok: false,
      error: { code: 'TWO_FACTOR_DISABLED_BY_POLICY', message: expect.stringContaining('turned off two-factor') },
    });
    expect(H.tenantCtx[0], 'read in the resolved workspace').toEqual(['tenant-1', 'user-1']);
    for (const s of [policy('optional'), policy('required'), {}, undefined]) {
      H.settings = s;
      expect(await twoFactorEnableRefusal({ tenantId: 'tenant-1', userId: 'user-1' })).toBeNull();
    }
    H.settings = policy('off');
    expect(await twoFactorEnableRefusal({ tenantId: 'tenant-1', userId: 'user-1', isSuperAdmin: true })).toBeNull();
  });

  it('every setup/enable endpoint refuses before doing any work', async () => {
    H.settings = policy('off');
    const routes = [
      ['@/app/api/tenant/2fa/setup/route', 'http://localhost/api/tenant/2fa/setup'],
      ['@/app/api/tenant/2fa/verify/route', 'http://localhost/api/tenant/2fa/verify'],
      ['@/app/api/auth/2fa/setup/route', 'http://localhost/api/auth/2fa/setup'],
      ['@/app/api/auth/2fa/verify/route', 'http://localhost/api/auth/2fa/verify'],
    ] as const;
    for (const [mod, url] of routes) {
      const { POST } = await import(mod);
      const res = await POST(req(url, { token: '123456' }));
      expect(res.status, url).toBe(403);
      expect((await res.json()).error.code, url).toBe('TWO_FACTOR_DISABLED_BY_POLICY');
    }
    expect(H.userReads, 'no user row read, no secret generated').toBe(0);
  });

  it('setup still works under "optional"', async () => {
    H.settings = policy('optional');
    const { POST } = await import('@/app/api/tenant/2fa/setup/route');
    const res = await POST(req('http://localhost/api/tenant/2fa/setup'));
    expect(res.status).not.toBe(403);
    expect(H.userReads).toBe(1);
  });

  it('existing TOTP users: sign-in ignores "off"; disable and backup codes are not gated', async () => {
    const { twoFactorPolicyStatus } = await import('@/lib/auth/two-factor-enrollment');
    expect(twoFactorPolicyStatus({ tenantSettings: policy('off'), totpEnabled: true, isSuperAdmin: false }).enroll).toBe(false);
    for (const f of ['app/api/tenant/2fa/disable/route.ts', 'app/api/auth/2fa/disable/route.ts', 'app/api/tenant/2fa/backup-codes/route.ts', 'lib/auth/api-handlers.ts']) {
      expect(readFileSync(f, 'utf8'), f).not.toContain('twoFactorEnableRefusal');
    }
  });
});
