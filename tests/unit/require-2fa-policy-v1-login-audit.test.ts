/**
 * #5303 (a): the deprecated POST /api/v1/auth/login issued a full 30-day
 * session to a user without TOTP in a workspace whose login policy requires
 * 2FA, which POST_login refuses. It now makes the same decision
 * (lib/auth/two-factor-policy.ts loginRequiresTwoFactorEnrollment) and issues
 * the same enrollment-only one-day session.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env['JWT_SECRET'] = process.env['JWT_SECRET'] || 'require-2fa-policy-v1-login-audit-secret';

const H = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  tenantSettings: undefined as unknown,
  sessionRows: [] as Record<string, unknown>[],
  cookies: [] as { value: string; maxAge: number }[],
}));

vi.mock('@/lib/db/rls', () => {
  const tx = {
    select: (fields: Record<string, unknown>) => {
      const b: Record<string, unknown> = {};
      for (const k of ['from', 'innerJoin', 'where', 'orderBy']) b[k] = () => b;
      b.limit = async () => {
        if ('settings' in fields) return H.tenantSettings === undefined ? [] : [{ settings: H.tenantSettings }];
        return H.user ? [H.user] : [];
      };
      return b;
    },
    insert: () => ({ values: async (row: Record<string, unknown>) => { H.sessionRows.push(row); return []; } }),
    // The TOTP step claim (finding 4) is UPDATE ... RETURNING; it wins here.
    update: () => ({ set: () => ({ where: () => ({ returning: async () => [{ id: H.user?.['id'] }] }) }) }),
  };
  return {
    isMockClient: (c: { execute?: unknown }) => typeof c?.execute !== 'function',
    withAuthLookupContext: async (cb: (t: unknown) => unknown) => cb(tx),
    withUserContext: async (_id: string, cb: (t: unknown) => unknown) => cb(tx),
    withTenantContext: vi.fn(),
    withAuthResolutionContext: vi.fn(),
  };
});
vi.mock('@/drizzle/db', () => ({ db: {} }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ set: (_n: string, v: string, o: { maxAge: number }) => H.cookies.push({ value: v, maxAge: o.maxAge }), get: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock('@/lib/security/brute-force', () => ({
  findLoginBlocks: vi.fn(async () => ({ ip: { blocked: false }, email: { blocked: false } })),
  recordFailedAttempt: vi.fn(async () => undefined),
  recordSuccessfulLogin: vi.fn(async () => undefined),
}));
vi.mock('@/lib/ip-whitelist', () => ({ checkLoginIpAllowed: vi.fn(async () => ({ allowed: true })) }));
vi.mock('@/lib/rate-limit', () => ({ limiters: { auth: { check: async () => ({ allowed: true, reset: 1 }) } } }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/client-ip', () => ({ getClientIp: () => '203.0.113.9' }));
vi.mock('@/lib/dev-logger', () => ({ devLogger: { auth: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
// The login matches the code to its time step (replay guard, finding 4).
vi.mock('@/lib/auth/totp', () => ({ TOTP_STEP_SECONDS: 30, matchTOTPStep: (_s: string, code: string) => (code === '123456' ? 59_000_000 : null) }));

const policy = (two_factor: Record<string, unknown>) => ({ login_policy: { two_factor } });

async function post(body: Record<string, unknown> = {}) {
  const bcrypt = (await import('bcryptjs')).default;
  H.user!['passwordHash'] ??= bcrypt.hashSync('pw-Correct-1', 4);
  const { POST } = await import('@/app/api/v1/auth/route');
  return POST(new Request('http://localhost/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'vitest' },
    body: JSON.stringify({ email: 'member@acme.test', password: 'pw-Correct-1', ...body }),
  }) as never);
}

async function scope(i = 0) {
  const { verifyToken } = await import('@/lib/auth/session');
  return verifyToken(H.cookies[i]!.value);
}

describe('POST /api/v1/auth/login applies the tenant 2FA policy (#5303 a)', () => {
  beforeEach(() => {
    H.user = {
      id: '11111111-1111-1111-1111-111111111111', email: 'member@acme.test', passwordHash: null,
      isSuperAdmin: false, emailVerified: true, totpEnabled: false, totpSecret: null, totpBackupCodes: null,
      lastTenantId: null,
    };
    H.tenantSettings = undefined;
    H.sessionRows = [];
    H.cookies = [];
  });

  it('policy required, grace over, no TOTP: enrollment-only one-day session', async () => {
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 0 });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ requires_2fa_enrollment: true, redirect: '/auth/two-factor-setup' });
    expect((await scope())?.scope).toBe('two_factor_enrollment');
    expect(H.cookies[0]!.maxAge).toBe(24 * 60 * 60);
    const row = H.sessionRows[0]!;
    expect((row['expiresAt'] as Date).getTime() - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
  });

  it('policy required but inside the grace period: the full session as before', async () => {
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 7, required_since: new Date().toISOString() });
    const res = await post();
    expect(await res.json()).not.toHaveProperty('requires_2fa_enrollment');
    expect(await scope()).toEqual({ userId: H.user!['id'] });
    expect(H.cookies[0]!.maxAge).toBe(30 * 24 * 60 * 60);
  });

  it('policy off or unset: unchanged full 30-day session', async () => {
    for (const settings of [policy({ enforcement: 'off' }), undefined]) {
      H.cookies = [];
      H.tenantSettings = settings;
      const res = await post();
      expect(await res.json()).not.toHaveProperty('requires_2fa_enrollment');
      expect(await scope()).toEqual({ userId: H.user!['id'] });
    }
  });

  it('TOTP user: the TOTP step, then a full session', async () => {
    H.user = { ...H.user!, totpEnabled: true, totpSecret: 'SECRET' };
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 0 });
    expect(await (await post()).json()).toMatchObject({ requires_2fa: true });
    expect(H.cookies).toEqual([]);
    await post({ totp_token: '123456' });
    expect(await scope()).toEqual({ userId: H.user!['id'] });
  });
});
