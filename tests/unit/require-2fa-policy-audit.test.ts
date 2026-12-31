/**
 * Tenant login policy "2FA required" (tenants.settings.login_policy.two_factor
 * .enforcement = 'required') was saved by the settings page and never read at
 * sign-in: a user without TOTP got a normal full session.
 *
 * POST_login now gives that user a session whose JWT carries
 * scope=two_factor_enrollment. verifyToken() refuses a scoped token unless the
 * caller opts in, and the opt-in callers (proxy.ts, requireAuth) allow only the
 * setup page and the enrollment APIs. Proxy behaviour is pinned in
 * tests/unit/proxy.test.ts, requireAuth in require-2fa-policy-requireauth-audit.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import bcrypt from 'bcryptjs';

process.env['JWT_SECRET'] = process.env['JWT_SECRET'] || 'require-2fa-policy-audit-secret';

const H = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  tenantSettings: undefined as unknown,
  policyReads: 0,
  sessionRows: [] as Record<string, unknown>[],
  cookies: [] as { value: string; maxAge: number }[],
}));

const fakeTx = {
  // The policy lookup selects `settings`; the reset route's account check selects the user.
  select: (fields: Record<string, unknown>) => {
    const b: Record<string, unknown> = {};
    for (const k of ['from', 'innerJoin', 'where', 'orderBy']) b[k] = () => b;
    b.limit = async () => {
      if (!('settings' in fields)) return H.user ? [H.user] : [];
      H.policyReads++;
      return H.tenantSettings === undefined ? [] : [{ settings: H.tenantSettings }];
    };
    return b;
  },
  delete: () => ({ where: async () => [] }),
  insert: () => ({ values: async (row: Record<string, unknown>) => { H.sessionRows.push(row); return []; } }),
  update: () => ({ set: () => ({ where: () => ({ returning: async () => (H.user ? [{ id: 'reset-1', userId: H.user['id'] }] : []) }) }) }),
};

vi.mock('@/drizzle/db', () => ({ db: { transaction: async (cb: (tx: unknown) => unknown) => cb(fakeTx) } }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ set: (_n: string, v: string, o: { maxAge: number }) => H.cookies.push({ value: v, maxAge: o.maxAge }), get: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock('@/lib/db/rls', () => ({
  setTokenIssueContext: vi.fn(),
  setUserContext: vi.fn(),
  withSecurityContext: vi.fn(),
  withTenantContext: vi.fn(),
  setTenantContext: vi.fn(),
  withUserContext: async (_id: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
  withAuthLookupContext: async () => (H.user ? [H.user] : []),
  withAuthResolutionContext: vi.fn(),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => null),
  limiters: { passwordReset: { check: vi.fn().mockResolvedValue({ allowed: true }) } },
  getRateLimitHeaders: vi.fn(() => ({})),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/modules/auto-install', () => ({ installDefaultModules: vi.fn() }));
vi.mock('@/lib/security/brute-force', () => ({
  isBlocked: vi.fn().mockResolvedValue({ blocked: false }),
  findLoginBlocks: vi.fn(async () => ({ ip: { blocked: false }, email: { blocked: false } })),
  recordFailedAttempt: vi.fn(),
  recordSuccessfulLogin: vi.fn(),
}));
vi.mock('@/lib/ip-whitelist', () => ({
  checkLoginIpAllowed: vi.fn().mockResolvedValue({ allowed: true, reason: 'no-whitelist' }),
  invalidateIpWhitelistCache: vi.fn(),
}));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(), sendWebhookNotification: vi.fn(), sendTelegram: vi.fn(), sendTelegramToUser: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/telegram-admin', () => ({ sendAdminTelegram: vi.fn(async () => undefined) }));
// The login matches the code to its time step (replay guard, finding 4).
vi.mock('@/lib/auth/totp', () => ({ TOTP_STEP_SECONDS: 30, matchTOTPStep: (_s: string, code: string) => (code === '123456' ? 59_000_000 : null) }));

const PASSWORD = 'Correct-Horse-Battery-9';
const HASH = bcrypt.hashSync(PASSWORD, 4);
const NOW = new Date('2026-06-15T00:00:00.000Z');

function policy(two_factor: Record<string, unknown>) {
  return { login_policy: { two_factor } };
}

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-1111-1111-111111111111', email: 'member@acme.test', fullName: 'Member',
    passwordHash: HASH, isSuperAdmin: false, emailVerified: true,
    totpEnabled: false, totpSecret: null, totpBackupCodes: null,
    lastTenantId: '44444444-4444-4444-4444-444444444444', deletedAt: null,
    ...overrides,
  };
}

function jsonLogin(body: Record<string, unknown>) {
  return new Request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'vitest' },
    body: JSON.stringify({ email: 'member@acme.test', password: PASSWORD, ...body }),
  }) as never;
}

function formLogin() {
  const form = new FormData();
  form.append('email', 'member@acme.test');
  form.append('password', PASSWORD);
  return {
    formData: async () => form,
    headers: new Headers({ 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'vitest' }),
    url: 'http://localhost/api/auth/login',
    method: 'POST',
  } as never;
}

/** The session JWT POST_login set, decoded the way requireAuth/proxy decode it. */
async function sessionScope(res: Response): Promise<{ full: boolean; scoped: { userId: string; scope?: string } | null }> {
  const cookie = res.headers.get('set-cookie') ?? '';
  const token = /nucrm_session=([^;]+)/.exec(cookie)?.[1];
  expect(token, 'a session cookie was set').toBeTruthy();
  const { verifyToken } = await import('@/lib/auth/session');
  const scoped = await verifyToken(token!);
  expect(scoped).not.toBeNull();
  return { full: scoped!.scope === undefined, scoped };
}

describe('requiresTwoFactorEnrollment (the policy decision)', () => {
  it('requires enrollment only for enforcement=required, no TOTP, not super admin', async () => {
    const { requiresTwoFactorEnrollment: r } = await import('@/lib/auth/two-factor-enrollment');
    const required = policy({ enforcement: 'required', grace_period_days: 0 });
    expect(r({ tenantSettings: required, totpEnabled: false, isSuperAdmin: false })).toBe(true);
    expect(r({ tenantSettings: required, totpEnabled: true, isSuperAdmin: false })).toBe(false);
    expect(r({ tenantSettings: required, totpEnabled: false, isSuperAdmin: true })).toBe(false);
    expect(r({ tenantSettings: policy({ enforcement: 'optional' }), totpEnabled: false, isSuperAdmin: false })).toBe(false);
    expect(r({ tenantSettings: policy({ enforcement: 'off' }), totpEnabled: false, isSuperAdmin: false })).toBe(false);
    expect(r({ tenantSettings: {}, totpEnabled: false, isSuperAdmin: false })).toBe(false);
    expect(r({ tenantSettings: undefined, totpEnabled: false, isSuperAdmin: false })).toBe(false);
  });

  it('honours the grace period from required_since', async () => {
    const { requiresTwoFactorEnrollment: r } = await import('@/lib/auth/two-factor-enrollment');
    const base = { totpEnabled: false, isSuperAdmin: false, now: NOW };
    const since = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString();
    expect(r({ ...base, tenantSettings: policy({ enforcement: 'required', grace_period_days: 7, required_since: since(3) }) })).toBe(false);
    expect(r({ ...base, tenantSettings: policy({ enforcement: 'required', grace_period_days: 7, required_since: since(7) }) })).toBe(true);
    // Saved before the stamp existed: the grace period starts now (the caller persists the stamp).
    expect(r({ ...base, tenantSettings: policy({ enforcement: 'required', grace_period_days: 7 }) })).toBe(false);
    expect(r({ ...base, tenantSettings: policy({ enforcement: 'required', grace_period_days: 0 }) })).toBe(true);
    // A stamp that is present but unreadable fails closed.
    expect(r({ ...base, tenantSettings: policy({ enforcement: 'required', grace_period_days: 7, required_since: 'garbage' }) })).toBe(true);
  });

  it('allows only the setup page and the enrollment APIs', async () => {
    const { isTwoFactorEnrollmentPath: ok } = await import('@/lib/auth/two-factor-enrollment');
    for (const p of ['/auth/two-factor-setup', '/api/tenant/2fa/setup', '/api/tenant/2fa/verify/', '/api/auth/2fa/verify', '/api/auth/logout', '/api/auth/csrf-token']) {
      expect(ok(p), p).toBe(true);
    }
    for (const p of ['/tenant/dashboard', '/api/tenant/contacts', '/api/tenant/2fa/disable', '/api/tenant/2fa/backup-codes', '/api/tenant/admin/login-policy', '/api/tenant/2fa/setup/x', '/api/v2/contacts']) {
      expect(ok(p), p).toBe(false);
    }
  });
});

describe('POST_login enforces the tenant 2FA policy', () => {
  beforeEach(() => {
    H.user = makeUser();
    H.tenantSettings = undefined;
    H.policyReads = 0;
  });

  it('policy required + no TOTP: enrollment-only session, pointed at the setup page', async () => {
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 0 });
    const { POST_login } = await import('@/lib/auth/api-handlers');
    const res = await POST_login(jsonLogin({ remember_me: true }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, requires_2fa_enrollment: true, redirect: '/auth/two-factor-setup' });
    const { full, scoped } = await sessionScope(res);
    expect(full).toBe(false);
    expect(scoped).toEqual({ userId: H.user!['id'], scope: 'two_factor_enrollment' });
    // remember_me does not stretch an enrollment session past one day.
    expect(res.headers.get('set-cookie')).toContain(`Max-Age=${24 * 60 * 60}`);
  });

  it('policy required + no TOTP on the form path: redirects to the setup page', async () => {
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 0 });
    const { POST_login } = await import('@/lib/auth/api-handlers');
    const res = await POST_login(formLogin());
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://localhost/auth/two-factor-setup');
    expect((await sessionScope(res)).full).toBe(false);
  });

  it('policy required + TOTP enabled: the TOTP step, then a normal full session', async () => {
    H.user = makeUser({ totpEnabled: true, totpSecret: 'SECRET' });
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 0 });
    const { POST_login } = await import('@/lib/auth/api-handlers');
    const challenge = await POST_login(jsonLogin({}));
    expect(await challenge.json()).toMatchObject({ requires_2fa: true });
    expect(challenge.headers.get('set-cookie')).toBeNull();

    const res = await POST_login(jsonLogin({ totp_token: '123456' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.requires_2fa_enrollment).toBeUndefined();
    const { full, scoped } = await sessionScope(res);
    expect(full).toBe(true);
    expect(scoped?.scope).toBeUndefined();
    expect(H.policyReads).toBe(0);
  });

  it('policy optional/off or unset: a normal full session', async () => {
    const { POST_login } = await import('@/lib/auth/api-handlers');
    for (const settings of [policy({ enforcement: 'optional' }), policy({ enforcement: 'off' }), {}, undefined]) {
      H.tenantSettings = settings;
      const res = await POST_login(jsonLogin({}));
      expect(res.status).toBe(200);
      expect((await res.json()).requires_2fa_enrollment).toBeUndefined();
      expect((await sessionScope(res)).full).toBe(true);
    }
  });

  it('policy required but still inside the grace period: a normal full session', async () => {
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 7, required_since: new Date().toISOString() });
    const { POST_login } = await import('@/lib/auth/api-handlers');
    const res = await POST_login(jsonLogin({}));
    expect((await sessionScope(res)).full).toBe(true);
  });

  it('super admin without TOTP: unchanged, full session and no tenant policy read', async () => {
    H.user = makeUser({ isSuperAdmin: true });
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 0 });
    const { POST_login } = await import('@/lib/auth/api-handlers');
    const res = await POST_login(jsonLogin({}));
    expect((await sessionScope(res)).full).toBe(true);
    expect(H.policyReads).toBe(0);
  });
});

describe('password reset applies the same policy to the session it issues', () => {
  beforeEach(() => {
    H.user = makeUser();
    H.tenantSettings = undefined;
    H.sessionRows = [];
    H.cookies = [];
  });

  async function reset() {
    const { POST } = await import('@/app/api/auth/reset-password/route');
    return POST(new Request('http://localhost/api/auth/reset-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'reset-token', password: 'Another-Strong-Pass-1!' }),
    }) as never);
  }

  it('policy required + no TOTP: enrollment-only one-day session', async () => {
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 0 });
    const res = await reset();
    expect(await res.json()).toMatchObject({ ok: true, requires_2fa_enrollment: true });
    const { verifyToken } = await import('@/lib/auth/session');
    expect((await verifyToken(H.cookies[0]!.value))?.scope).toBe('two_factor_enrollment');
    expect(H.cookies[0]!.maxAge).toBe(24 * 60 * 60);
  });

  it('#5302 still wins: a TOTP user in a 2FA-required tenant gets no session at all', async () => {
    H.user = makeUser({ totpEnabled: true, totpSecret: 'secret' });
    H.tenantSettings = policy({ enforcement: 'required', grace_period_days: 0 });
    const res = await reset();
    expect(await res.json()).toEqual({ ok: true, requires_login: true });
    expect(H.cookies).toEqual([]);
    expect(H.sessionRows).toEqual([]);
  });

  it('policy off: the full 30-day session as before', async () => {
    H.tenantSettings = policy({ enforcement: 'off' });
    const res = await reset();
    expect(await res.json()).toEqual({ ok: true });
    const { verifyToken } = await import('@/lib/auth/session');
    expect(await verifyToken(H.cookies[0]!.value)).toEqual({ userId: H.user!['id'] });
    expect(H.cookies[0]!.maxAge).toBe(30 * 24 * 60 * 60);
  });
});

describe('readers that do not enforce the scope refuse it', () => {
  it('getCurrentUserForToken treats an enrollment session as signed out, without a DB read', async () => {
    const { createToken, getCurrentUserForToken } = await import('@/lib/auth/session');
    const rls = await import('@/lib/db/rls');
    const token = await createToken('11111111-1111-1111-1111-111111111111', 1, 'two_factor_enrollment');
    expect(await getCurrentUserForToken(token)).toBeNull();
    expect(rls.withAuthResolutionContext).not.toHaveBeenCalled();
  });
});
