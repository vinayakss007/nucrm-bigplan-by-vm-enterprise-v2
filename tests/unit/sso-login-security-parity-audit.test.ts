/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * SSO sign-in skipped three checks password sign-in runs (POST_login): the
 * tenant IP allow-list, the TOTP step, and the tenant "2FA required" policy.
 * Both callbacks minted a full 30-day session straight after the assertion.
 * Now the checks run before any session (lib/auth/sso/login-security.ts), and
 * a TOTP user finishes at POST /api/auth/sso/2fa.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getTableName } from 'drizzle-orm';
import { NextRequest } from 'next/server';

process.env['JWT_SECRET'] = 'test-secret-for-sso-login-security-parity-0123456789';

const H = vi.hoisted(() => ({
  ops: [] as string[],
  user: null as null | Record<string, unknown>,
  member: null as null | { id: string; status: string },
  settings: {} as unknown,
  ipAllowed: true,
  enroll: false,
  tokens: [] as Array<{ userId: string; days?: number; scope?: string }>,
  cookies: [] as Array<{ token: string; days?: number }>,
  secondFactor: { ok: true } as { ok: true; method?: string } | { ok: false; reason: 'invalid' | 'replayed' },
  failed: [] as string[],
  succeeded: 0,
  blocked: false,
}));

const VERIFIED = { 'corp.test': { token: 't', verified_at: '2026-01-01T00:00:00.000Z' } };

function fakeTx() {
  const select = (fields?: Record<string, unknown>) => {
    let table = '';
    const resolve = (): unknown[] => {
      if (table === 'users') return H.user ? [H.user] : [];
      if (table === 'tenants') return [{ settings: H.settings }];
      if (table === 'tenant_members') {
        if (fields && 'n' in fields) return [{ n: 0 }];
        return H.member ? [H.member] : [];
      }
      if (table === 'roles') return [{ id: 'role-rep', slug: 'sales_rep', sortOrder: 5 }];
      if (table === 'sso_providers') {
        return [{
          id: 'prov', tenantId: 'tenant', providerType: 'oidc', isActive: true, name: 'IdP',
          config: { issuer: 'https://idp.test', clientId: 'c', clientSecret: 's', email_domains: ['corp.test'], domain_verification: VERIFIED },
        }];
      }
      return [];
    };
    const b: Record<string, unknown> = {};
    b['from'] = (t: object) => { table = getTableName(t as never); return b; };
    b['where'] = () => b;
    b['limit'] = () => Promise.resolve(resolve());
    b['then'] = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(resolve()).then(res, rej);
    return b;
  };
  const write = (kind: string) => (t: object) => {
    const name = getTableName(t as never);
    const done = () => { H.ops.push(`${kind}:${name}`); return [{ id: `${kind}-${name}` }]; };
    return {
      values: () => ({ returning: async () => done(), then: (r: (v: unknown) => unknown) => Promise.resolve(done()).then(r) }),
      set: () => ({ where: () => ({ returning: async () => done(), then: (r: (v: unknown) => unknown) => Promise.resolve(done()).then(r) }) }),
    };
  };
  return { execute: async () => [], select, insert: write('insert'), update: write('update') };
}

vi.mock('@/drizzle/db', () => ({ db: fakeTx() }));
vi.mock('@/lib/db/rls', () => ({
  withSecurityContext: async (fn: (tx: unknown) => unknown) => fn(fakeTx()),
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn(fakeTx()),
  withAuthLookupContext: async (fn: (tx: unknown) => unknown) => fn(fakeTx()),
}));
vi.mock('@/lib/db/sso-lookup-context', () => ({
  withSsoProviderLookupContext: async () => [{
    id: 'prov', tenantId: 'tenant', config: { email_domains: ['corp.test'], domain_verification: VERIFIED }, isActive: true,
  }],
}));
vi.mock('@/lib/auth/sso/state', () => ({
  readSsoState: async () => ({ providerId: 'prov', tenantId: 'tenant', state: 'st', nonce: 'n', redirectTo: '/tenant/deals' }),
  clearSsoState: async () => undefined,
  sanitizeRedirectTo: (v: string | undefined, f: string) => v || f,
}));
vi.mock('@/lib/auth/sso/oidc', () => ({
  exchangeAndVerify: async () => ({ email: 'ann@corp.test', email_verified: true }),
  loadProviderConfig: (raw: { email_domains?: string[] }) => ({
    issuer: 'https://idp.test', client_id: 'c', client_secret: 's', email_domains: raw.email_domains,
  }),
  OidcError: class OidcError extends Error {},
}));
vi.mock('@/lib/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/session')>()),
  createToken: async (userId: string, days?: number, scope?: string) => { H.tokens.push({ userId, days, scope }); return `tok-${H.tokens.length}`; },
  hashToken: async (t: string) => `hash-${t}`,
  setSessionCookie: async (token: string, days?: number) => { H.cookies.push({ token, days }); H.ops.push('cookie'); },
}));
vi.mock('@/lib/ip-whitelist', () => ({
  checkLoginIpAllowed: async () => (H.ipAllowed ? { allowed: true, reason: 'matched' } : { allowed: false, reason: 'not-matched' }),
}));
vi.mock('@/lib/auth/two-factor-policy', () => ({
  loginRequiresTwoFactorEnrollment: async () => H.enroll,
}));
vi.mock('@/lib/auth/totp-login', () => ({
  verifyLoginSecondFactor: async () => H.secondFactor,
}));
vi.mock('@/lib/security/brute-force', () => ({
  findLoginBlocks: async () => ({
    ip: H.blocked ? { blocked: true, blockedUntil: new Date(Date.now() + 60_000) } : { blocked: false },
    email: { blocked: false },
  }),
  recordFailedAttempt: async (_e: string, _ip: string, _ua: string | undefined, reason: string) => { H.failed.push(reason); },
  recordSuccessfulLogin: async () => { H.succeeded += 1; },
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: async () => undefined }));
vi.mock('@/lib/crypto', () => ({ decrypt: () => 's' }));

import {
  decideSsoLoginStep, idpEnforcesMfa, readSsoTotpChallenge, signSsoTotpChallenge,
  SSO_IP_NOT_ALLOWED_MESSAGE, SSO_TOTP_COOKIE, SSO_TOTP_LOGIN_PATH,
} from '@/lib/auth/sso/login-security';
import { TWO_FACTOR_ENROLLMENT_SCOPE, TWO_FACTOR_SETUP_PATH } from '@/lib/auth/two-factor-enrollment';

const member = { id: 'ann', email: 'ann@corp.test', passwordHash: null, emailVerified: true, deletedAt: null, isSuperAdmin: false, totpEnabled: false, totpSecret: null, totpBackupCodes: null };

beforeEach(() => {
  H.ops = [];
  H.user = { ...member };
  H.member = { id: 'm', status: 'active' };
  H.settings = {};
  H.ipAllowed = true;
  H.enroll = false;
  H.tokens = [];
  H.cookies = [];
  H.secondFactor = { ok: true, method: 'totp' };
  H.failed = [];
  H.succeeded = 0;
  H.blocked = false;
});

const callback = async () => {
  process.env['NEXT_PUBLIC_APP_URL'] = 'https://app.test';
  const { GET } = await import('@/app/api/auth/sso/callback/route');
  const res = await GET(new NextRequest('https://app.test/api/auth/sso/callback?code=c&state=st'));
  return { res, location: decodeURIComponent((res.headers.get('location') ?? '').replace(/\+/g, ' ')) };
};

const sessionWrites = () => H.ops.filter((o) => o === 'insert:sessions' || o === 'insert:sso_sessions' || o === 'cookie');

describe('decideSsoLoginStep (pure)', () => {
  const base = { ipAllowed: true, totpEnabled: false, idpEnforcesMfa: false, enrollRequired: false };
  it('runs the IP allow-list first', () => {
    expect(decideSsoLoginStep({ ...base, ipAllowed: false, totpEnabled: true, idpEnforcesMfa: true })).toEqual({ step: 'ip_denied' });
  });
  it('requires the TOTP step for a TOTP user by default', () => {
    expect(decideSsoLoginStep({ ...base, totpEnabled: true })).toEqual({ step: 'totp' });
  });
  it('an IdP the tenant says enforces MFA is the second factor: no TOTP step, no enrollment', () => {
    expect(decideSsoLoginStep({ ...base, totpEnabled: true, idpEnforcesMfa: true })).toEqual({ step: 'session', enroll: false });
    expect(decideSsoLoginStep({ ...base, enrollRequired: true, idpEnforcesMfa: true })).toEqual({ step: 'session', enroll: false });
  });
  it('applies the 2FA policy to a user without TOTP', () => {
    expect(decideSsoLoginStep({ ...base, enrollRequired: true })).toEqual({ step: 'session', enroll: true });
    expect(decideSsoLoginStep(base)).toEqual({ step: 'session', enroll: false });
  });
});

describe('idpEnforcesMfa', () => {
  it('is on only for an explicit true under login_policy.sso', () => {
    expect(idpEnforcesMfa({ login_policy: { sso: { idp_enforces_mfa: true } } })).toBe(true);
    expect(idpEnforcesMfa({ login_policy: { sso: { idp_enforces_mfa: 'true' } } })).toBe(false);
    expect(idpEnforcesMfa({ login_policy: {} })).toBe(false);
    expect(idpEnforcesMfa(null)).toBe(false);
  });
});

describe('OIDC callback', () => {
  it('a plain sign-in still gets a full 30-day session', async () => {
    const { location } = await callback();
    expect(location).toBe('https://app.test/tenant/deals');
    expect(H.tokens).toEqual([{ userId: 'ann', days: 30, scope: undefined }]);
    expect(sessionWrites()).toEqual(['insert:sessions', 'insert:sso_sessions', 'cookie']);
  });

  it('refuses an address outside the tenant IP allow-list, with no session', async () => {
    H.ipAllowed = false;
    const { location } = await callback();
    expect(location).toContain('/auth/login');
    expect(location).toContain(SSO_IP_NOT_ALLOWED_MESSAGE);
    expect(sessionWrites()).toEqual([]);
    expect(H.tokens).toEqual([]);
  });

  it('a TOTP user gets the code step, not a session', async () => {
    H.user = { ...member, totpEnabled: true };
    const { res, location } = await callback();
    expect(location).toBe(`https://app.test${SSO_TOTP_LOGIN_PATH}`);
    expect(sessionWrites()).toEqual([]);
    expect(H.tokens).toEqual([]);
    const cookie = res.cookies.get(SSO_TOTP_COOKIE);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.path).toBe('/api/auth/sso');
    const challenge = await readSsoTotpChallenge(cookie?.value);
    expect(challenge).toEqual({ userId: 'ann', tenantId: 'tenant', providerId: 'prov', redirectTo: '/tenant/deals' });
  });

  it('skips the TOTP step when the tenant says its IdP enforces MFA', async () => {
    H.user = { ...member, totpEnabled: true };
    H.settings = { login_policy: { sso: { idp_enforces_mfa: true } } };
    const { location } = await callback();
    expect(location).toBe('https://app.test/tenant/deals');
    expect(H.tokens).toEqual([{ userId: 'ann', days: 30, scope: undefined }]);
  });

  it('"2FA required" past the deadline: an enrollment-only session that opens the setup page', async () => {
    H.enroll = true;
    const { location } = await callback();
    expect(location).toBe(`https://app.test${TWO_FACTOR_SETUP_PATH}`);
    expect(H.tokens).toEqual([{ userId: 'ann', days: 1, scope: TWO_FACTOR_ENROLLMENT_SCOPE }]);
    expect(H.cookies).toEqual([{ token: 'tok-1', days: 1 }]);
  });
});

describe('legacy SSO callback (lib/auth/sso.ts)', () => {
  const legacy = async () => (await import('@/lib/auth/sso')).handleSSOCallback('tenant', 'prov', { code: 'c' }, { ip: '203.0.113.9' });

  it('returns the code step for a TOTP user and writes no session', async () => {
    H.user = { ...member, totpEnabled: true };
    const result = await legacy();
    expect(result.kind).toBe('totp');
    expect(sessionWrites()).toEqual([]);
    if (result.kind === 'totp') expect((await readSsoTotpChallenge(result.challenge))?.userId).toBe('ann');
  });

  it('refuses an address outside the allow-list', async () => {
    H.ipAllowed = false;
    await expect(legacy()).rejects.toThrow(SSO_IP_NOT_ALLOWED_MESSAGE);
    expect(sessionWrites()).toEqual([]);
  });

  it('issues an enrollment-only session under the 2FA policy', async () => {
    H.enroll = true;
    const result = await legacy();
    expect(result).toMatchObject({ kind: 'session', enroll: true, days: 1 });
    expect(H.tokens).toEqual([{ userId: 'ann', days: 1, scope: TWO_FACTOR_ENROLLMENT_SCOPE }]);
  });
});

describe('the challenge token', () => {
  it('is not a session token, and a session token is not a challenge', async () => {
    const challenge = await signSsoTotpChallenge({ userId: 'ann', tenantId: 'tenant', providerId: 'prov', redirectTo: '/tenant' });
    const { verifyToken } = await vi.importActual<typeof import('@/lib/auth/session')>('@/lib/auth/session');
    expect(await verifyToken(challenge)).toBeNull();
    const { createToken } = await vi.importActual<typeof import('@/lib/auth/session')>('@/lib/auth/session');
    expect(await readSsoTotpChallenge(await createToken('ann'))).toBeNull();
    expect(await readSsoTotpChallenge('garbage')).toBeNull();
  });

  it('never carries an off-site redirect', async () => {
    const challenge = await signSsoTotpChallenge({ userId: 'ann', tenantId: 'tenant', providerId: 'prov', redirectTo: '//evil.test' });
    expect((await readSsoTotpChallenge(challenge))?.redirectTo).toBe('/tenant');
  });
});

describe('POST /api/auth/sso/2fa', () => {
  const post = async (opts: { cookie?: string | null; body?: unknown } = {}) => {
    const cookie = opts.cookie === undefined
      ? await signSsoTotpChallenge({ userId: 'ann', tenantId: 'tenant', providerId: 'prov', redirectTo: '/tenant/deals' })
      : opts.cookie;
    const { POST } = await import('@/app/api/auth/sso/2fa/route');
    const req = new NextRequest('https://app.test/api/auth/sso/2fa', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie: `${SSO_TOTP_COOKIE}=${cookie}` } : {}) },
      body: JSON.stringify(opts.body ?? { totp_token: '123456' }),
    });
    const res = await POST(req);
    return { res, json: await res.json() as Record<string, unknown> };
  };

  beforeEach(() => { H.user = { ...member, totpEnabled: true, totpSecret: 'S' }; });

  it('without a challenge: 401, no session', async () => {
    const { res, json } = await post({ cookie: null });
    expect(res.status).toBe(401);
    expect((json['error'] as { code?: string })?.code).toBe('SSO_2FA_EXPIRED');
    expect(sessionWrites()).toEqual([]);
  });

  it('a wrong code is a failed attempt and issues nothing', async () => {
    H.secondFactor = { ok: false, reason: 'invalid' };
    const { res, json } = await post();
    expect(res.status).toBe(401);
    expect(json['error']).toMatchObject({ code: 'INVALID_2FA_CODE', details: { requires_2fa: true } });
    expect(H.failed).toEqual(['Invalid 2FA code']);
    expect(sessionWrites()).toEqual([]);
  });

  it('honours the brute-force lockout before checking the code', async () => {
    H.blocked = true;
    const { res } = await post();
    expect(res.status).toBe(429);
    expect(sessionWrites()).toEqual([]);
  });

  it('re-checks the IP allow-list', async () => {
    H.ipAllowed = false;
    const { res, json } = await post();
    expect(res.status).toBe(403);
    expect((json['error'] as { code?: string })?.code).toBe('ERR_IP_NOT_ALLOWED');
    expect(sessionWrites()).toEqual([]);
  });

  it('a user whose TOTP was switched off since the callback starts again', async () => {
    H.user = { ...member, totpEnabled: false };
    const { res } = await post();
    expect(res.status).toBe(401);
    expect(sessionWrites()).toEqual([]);
  });

  it('a valid code issues the full session and clears the challenge', async () => {
    const { res, json } = await post();
    expect(res.status).toBe(200);
    expect(json).toEqual({ ok: true, redirect: '/tenant/deals' });
    expect(H.succeeded).toBe(1);
    expect(H.tokens).toEqual([{ userId: 'ann', days: 30, scope: undefined }]);
    expect(sessionWrites()).toEqual(['insert:sessions', 'insert:sso_sessions', 'cookie']);
    expect(res.cookies.get(SSO_TOTP_COOKIE)?.value).toBe('');
  });
});
