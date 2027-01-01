/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #7 — an attacker registers `newhire@victimcorp.com` (or renames their
 * account to it) before the employee's first SSO login. The SSO callback used to
 * find that account by email, mark it verified and add it to the company
 * workspace, and the attacker kept their password login. Now an existing password
 * account with an unverified email is refused, before any write.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getTableName } from 'drizzle-orm';

const H = vi.hoisted(() => ({
  ops: [] as string[],
  user: null as null | Record<string, unknown>,
  member: null as null | { id: string; status: string },
}));

// Stacked on finder3 #1: the OIDC path links or creates accounts only for a
// DNS-verified domain, and the legacy path signs in existing members only.
const VERIFIED = { 'victimcorp.com': { token: 't', verified_at: '2026-01-01T00:00:00.000Z' } };

function fakeTx() {
  const select = (fields?: Record<string, unknown>) => {
    let table = '';
    const resolve = (): unknown[] => {
      if (table === 'users') return H.user ? [H.user] : [];
      if (table === 'tenant_members') {
        if (fields && 'n' in fields) return [{ n: 0 }];
        return H.member ? [H.member] : [];
      }
      if (table === 'roles') return [{ id: 'role-rep', slug: 'sales_rep', sortOrder: 5 }];
      if (table === 'sso_providers') {
        return [{
          id: 'prov', tenantId: 'tenant', providerType: 'oidc', isActive: true, name: 'IdP',
          config: { issuer: 'https://idp.test', clientId: 'c', clientSecret: 's', email_domains: ['victimcorp.com'], domain_verification: VERIFIED },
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
    const chain = {
      values: () => ({ returning: async () => done(), then: (r: (v: unknown) => unknown) => Promise.resolve(done()).then(r) }),
      set: () => ({ where: () => ({ returning: async () => done(), then: (r: (v: unknown) => unknown) => Promise.resolve(done()).then(r) }) }),
    };
    return chain;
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
    id: 'prov', tenantId: 'tenant', config: { email_domains: ['victimcorp.com'], domain_verification: VERIFIED }, isActive: true,
  }],
}));
vi.mock('@/lib/auth/sso/state', () => ({
  readSsoState: async () => ({ providerId: 'prov', tenantId: 'tenant', state: 'st', nonce: 'n', redirectTo: '/tenant' }),
  clearSsoState: async () => undefined,
  sanitizeRedirectTo: (v: string | undefined, f: string) => v || f,
}));
vi.mock('@/lib/auth/sso/oidc', () => ({
  exchangeAndVerify: async () => ({ email: 'newhire@victimcorp.com', email_verified: true }),
  loadProviderConfig: (raw: { email_domains?: string[] }) => ({
    issuer: 'https://idp.test', client_id: 'c', client_secret: 's', email_domains: raw.email_domains,
  }),
  OidcError: class OidcError extends Error {},
}));
vi.mock('@/lib/auth/session', () => ({
  createToken: async () => 'tok',
  hashToken: async () => 'tok-hash',
  setSessionCookie: async () => { H.ops.push('cookie'); },
}));
// The sign-in checks after the assertion (IP allow-list, TOTP, 2FA policy) are
// covered by sso-login-security-parity-audit.test.ts; here they pass.
vi.mock('@/lib/auth/sso/login-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/sso/login-security')>()),
  resolveSsoLoginStep: async () => ({ step: 'session', enroll: false }),
}));
vi.mock('@/lib/errors-server', () => ({ logError: async () => undefined }));
vi.mock('@/lib/crypto', () => ({ decrypt: () => 's' }));

import { isUnverifiedPasswordAccount, UNVERIFIED_PASSWORD_ACCOUNT_MESSAGE } from '@/lib/auth/sso/account-link';
import { SSO_DENY } from '@/lib/auth/sso/login-policy';

const squatter = { id: 'squatter', email: 'newhire@victimcorp.com', passwordHash: '$2b$10$x', emailVerified: false, deletedAt: null, isSuperAdmin: false };

beforeEach(() => {
  H.ops = [];
  H.user = null;
  H.member = null;
});

const callback = async () => {
  process.env['NEXT_PUBLIC_APP_URL'] = 'https://app.test';
  const { GET } = await import('@/app/api/auth/sso/callback/route');
  const res = await GET(new Request('https://app.test/api/auth/sso/callback?code=c&state=st') as never);
  return { status: res.status, location: decodeURIComponent((res.headers.get('location') ?? '').replace(/\+/g, ' ')) };
};

describe('isUnverifiedPasswordAccount', () => {
  it('flags only accounts with a password and an unverified email', () => {
    expect(isUnverifiedPasswordAccount({ passwordHash: 'h', emailVerified: false })).toBe(true);
    expect(isUnverifiedPasswordAccount({ passwordHash: 'h', emailVerified: null })).toBe(true);
    expect(isUnverifiedPasswordAccount({ passwordHash: 'h', emailVerified: true })).toBe(false);
    expect(isUnverifiedPasswordAccount({ passwordHash: null, emailVerified: false })).toBe(false);
  });
});

describe('OIDC callback (finder3 #7)', () => {
  it('refuses to adopt an unverified password account and writes nothing', async () => {
    H.user = squatter;
    const res = await callback();
    expect(res.status).toBe(302);
    expect(res.location).toContain('/auth/login');
    expect(res.location).toContain(UNVERIFIED_PASSWORD_ACCOUNT_MESSAGE);
    // Not marked verified, no membership, no session.
    expect(H.ops).toEqual([]);
  });

  it('still links a verified password account', async () => {
    H.user = { ...squatter, id: 'employee', emailVerified: true };
    const res = await callback();
    expect(res.location).toBe('https://app.test/tenant');
    expect(H.ops).toContain('update:users');
    expect(H.ops).toContain('insert:tenant_members');
    expect(H.ops).toContain('insert:sessions');
  });

  it('still creates a brand-new account', async () => {
    const res = await callback();
    expect(res.location).toBe('https://app.test/tenant');
    expect(H.ops).toContain('insert:users');
  });

  it('the finder3 #1 policy still runs first: a super admin gets its refusal, nothing written', async () => {
    H.user = { ...squatter, isSuperAdmin: true };
    const res = await callback();
    expect(res.location).toContain(SSO_DENY.superAdmin);
    expect(H.ops).toEqual([]);
  });
});

describe('legacy SSO callback (finder3 #7)', () => {
  it('refuses an unverified password account with a 403-mapped error and no session', async () => {
    // Even an active member: the legacy path admits members only (finder3 #1).
    H.user = squatter;
    H.member = { id: 'm', status: 'active' };
    const { handleSSOCallback } = await import('@/lib/auth/sso');
    await expect(handleSSOCallback('tenant', 'prov', { code: 'c' })).rejects.toThrow(UNVERIFIED_PASSWORD_ACCOUNT_MESSAGE);
    expect(H.ops).toEqual([]);
  });
});
