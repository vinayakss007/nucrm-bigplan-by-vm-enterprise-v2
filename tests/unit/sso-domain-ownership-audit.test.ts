/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #1 — any workspace admin could list any email domain on an SSO provider,
 * point it at an IdP they run, and be signed in as any user with that email,
 * super admins included. Now:
 *  - a domain counts only after a DNS TXT proof, and one tenant owns it;
 *  - `/api/auth/sso/start` routes only to a verified provider;
 *  - the callback never signs in a super admin, and on an unverified domain only
 *    an existing single-workspace member (no account is created or linked).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getTableName } from 'drizzle-orm';

const H = vi.hoisted(() => ({
  ops: [] as string[],
  user: null as null | { id: string; isSuperAdmin: boolean; deletedAt: Date | null },
  member: null as null | { id: string; status: string },
  others: 0,
  providerConfig: {} as Record<string, unknown>,
  /** Rows the domain-lookup read returns for other tenants (verify-domain tests). */
  otherProviders: [] as { id: string; config: unknown }[],
  ownProvider: null as null | { config: unknown },
  claims: { email: 'ceo@victimcorp.com' } as Record<string, unknown>,
}));

/** A chainable fake transaction that answers by table name. */
function fakeTx() {
  const select = (fields?: Record<string, unknown>) => {
    let table = '';
    const resolve = (): unknown[] => {
      if (table === 'users') return H.user ? [H.user] : [];
      if (table === 'tenant_members') {
        if (fields && 'n' in fields) return [{ n: H.others }];
        return H.member ? [H.member] : [];
      }
      if (table === 'roles') return [{ id: 'role-rep', slug: 'sales_rep', sortOrder: 5 }];
      if (table === 'sso_providers') {
        H.ops.push('select:sso_providers');
        // The verify flow reads its own row (limit) and the other tenants' rows (no limit).
        return limited ? (H.ownProvider ? [H.ownProvider] : []) : H.otherProviders;
      }
      return [];
    };
    let limited = false;
    const b: Record<string, unknown> = {};
    b['from'] = (t: object) => { table = getTableName(t as never); return b; };
    b['where'] = () => b;
    b['for'] = () => b;
    b['orderBy'] = () => b;
    b['limit'] = () => { limited = true; return Promise.resolve(resolve()); };
    b['then'] = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(resolve()).then(res, rej);
    return b;
  };
  return {
    execute: async (q: unknown) => { H.ops.push('execute'); void q; return []; },
    select,
    insert: (t: object) => ({
      values: (row: Record<string, unknown>) => {
        const name = getTableName(t as never);
        H.ops.push(`insert:${name}`);
        const out = [{ id: `new-${name}`, ...row }];
        return { returning: () => Promise.resolve(out), then: (r: (v: unknown) => unknown) => Promise.resolve(out).then(r) };
      },
    }),
    update: (t: object) => ({
      set: (patch: Record<string, unknown>) => ({
        where: () => {
          const name = getTableName(t as never);
          H.ops.push(`update:${name}`);
          if (name === 'sso_providers') H.providerConfig = patch['config'] as Record<string, unknown>;
          const out = [{ id: 'row' }];
          return { returning: () => Promise.resolve(out), then: (r: (v: unknown) => unknown) => Promise.resolve(out).then(r) };
        },
      }),
    }),
  };
}

vi.mock('@/lib/db/rls', () => ({
  withSecurityContext: async (fn: (tx: unknown) => unknown) => fn(fakeTx()),
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn(fakeTx()),
}));
vi.mock('@/lib/db/sso-lookup-context', () => ({
  withSsoProviderLookupContext: async () => [{
    id: 'prov-b', tenantId: 'tenant-b', config: H.providerConfig, isActive: true,
  }],
  setSsoDomainLookupContext: async () => { H.ops.push('domain-claim'); },
}));
vi.mock('@/lib/auth/sso/state', () => ({
  readSsoState: async () => ({ providerId: 'prov-b', tenantId: 'tenant-b', state: 'st', nonce: 'n', redirectTo: '/tenant' }),
  clearSsoState: async () => undefined,
  sanitizeRedirectTo: (v: string | undefined, f: string) => v || f,
}));
vi.mock('@/lib/auth/sso/oidc', () => ({
  exchangeAndVerify: async () => H.claims,
  loadProviderConfig: (raw: { email_domains?: string[] }) => ({
    issuer: 'https://idp.attacker.test', client_id: 'c', client_secret: 's', email_domains: raw.email_domains,
  }),
}));
vi.mock('@/lib/auth/session', () => ({
  createToken: async () => 'tok',
  hashToken: async () => 'tok-hash',
  setSessionCookie: async () => { H.ops.push('cookie'); },
}));
vi.mock('@/lib/state/transition', () => ({ transitionStatus: async () => ({ ok: true }) }));
// The sign-in checks after the assertion (IP allow-list, TOTP, 2FA policy) are
// covered by sso-login-security-parity-audit.test.ts; here they pass.
vi.mock('@/lib/auth/sso/login-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/sso/login-security')>()),
  resolveSsoLoginStep: async () => ({ step: 'session', enroll: false }),
}));
vi.mock('@/lib/errors-server', () => ({ logError: async () => undefined }));
vi.mock('@/lib/crypto', () => ({ decrypt: () => 's', encrypt: () => 'enc' }));

import {
  checkDomainTxt,
  isDomainVerified,
  reconcileDomainVerification,
  txtHostFor,
  txtValueFor,
  verifiedDomains,
} from '@/lib/auth/sso/domain-verification';
import { decideSsoLogin, SSO_DENY } from '@/lib/auth/sso/login-policy';

const VERIFIED_AT = '2026-01-01T00:00:00.000Z';
const verifiedCfg = (domain: string) => ({
  email_domains: [domain],
  domain_verification: { [domain]: { token: 'tkn', verified_at: VERIFIED_AT } },
});
const unverifiedCfg = (domain: string) => ({
  email_domains: [domain],
  domain_verification: { [domain]: { token: 'tkn', verified_at: null } },
});

beforeEach(() => {
  H.ops = [];
  H.user = null;
  H.member = null;
  H.others = 0;
  H.providerConfig = unverifiedCfg('victimcorp.com');
  H.otherProviders = [];
  H.ownProvider = null;
  H.claims = { email: 'ceo@victimcorp.com' };
});

describe('DNS TXT proof', () => {
  it('matches only the exact token at the challenge host', async () => {
    const seen: string[] = [];
    const resolver = async (host: string) => { seen.push(host); return [['v=spf1 -all'], [txtValueFor('tkn')]]; };
    expect(await checkDomainTxt('acme.com', 'tkn', resolver)).toBe(true);
    expect(seen).toEqual([txtHostFor('acme.com')]);
    expect(await checkDomainTxt('acme.com', 'other', resolver)).toBe(false);
  });

  it('joins chunked records and treats DNS errors as a failed check', async () => {
    const value = txtValueFor('tkn');
    expect(await checkDomainTxt('acme.com', 'tkn', async () => [[value.slice(0, 10), value.slice(10)]])).toBe(true);
    expect(await checkDomainTxt('acme.com', 'tkn', async () => { throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); })).toBe(false);
  });

  it('a claimed domain starts unverified, and keeps its state only while it stays claimed', () => {
    const first = reconcileDomainVerification(['victimcorp.com'], {});
    expect(first['victimcorp.com']!.verified_at).toBeNull();
    expect(first['victimcorp.com']!.token.length).toBeGreaterThan(20);

    const kept = reconcileDomainVerification(['victimcorp.com', 'new.com'], verifiedCfg('victimcorp.com'));
    expect(kept['victimcorp.com']).toEqual({ token: 'tkn', verified_at: VERIFIED_AT });
    expect(kept['new.com']!.verified_at).toBeNull();

    const dropped = reconcileDomainVerification(['other.com'], verifiedCfg('victimcorp.com'));
    expect(dropped['victimcorp.com']).toBeUndefined();
  });

  it('a provider created before this change has every domain unverified', () => {
    const legacy = { email_domains: ['acme.com'] };
    expect(isDomainVerified(legacy, 'acme.com')).toBe(false);
    expect(verifiedDomains(legacy)).toEqual([]);
    // Verification of a domain the provider no longer lists does not count.
    expect(isDomainVerified({ ...verifiedCfg('acme.com'), email_domains: [] }, 'acme.com')).toBe(false);
  });
});

describe('claiming another workspace\'s domain', () => {
  it('the request body cannot mark a domain verified', async () => {
    process.env['ENCRYPTION_KEY'] = 'k'.repeat(64);
    const { buildEncryptedConfig } = await import('@/app/api/tenant/sso/providers/route');
    const cfg = buildEncryptedConfig({
      name: 'evil', issuer: 'https://idp.attacker.test', client_id: 'c', client_secret: 's',
      email_domains: ['victimcorp.com'],
      // Smuggled in the body: must be ignored.
      ...({ domain_verification: { 'victimcorp.com': { token: 'x', verified_at: VERIFIED_AT } } } as object),
    });
    expect(cfg).not.toBeInstanceOf(Response);
    expect(isDomainVerified(cfg, 'victimcorp.com')).toBe(false);
  });

  it('/sso/start ignores an unverified claim and routes to the verified owner', async () => {
    const { pickVerifiedProvider } = await import('@/app/api/auth/sso/start/route');
    const squatter = { id: 'attacker', config: unverifiedCfg('victimcorp.com') };
    const owner = { id: 'owner', config: verifiedCfg('victimcorp.com') };
    expect(pickVerifiedProvider([squatter], 'victimcorp.com')).toBeUndefined();
    expect(pickVerifiedProvider([squatter, owner], 'victimcorp.com')?.id).toBe('owner');
  });

  it('verify-domain refuses a domain another workspace already verified (409 path)', async () => {
    const { verifyProviderDomain } = await import('@/lib/auth/sso/domain-claim');
    H.ownProvider = { config: unverifiedCfg('victimcorp.com') };
    H.otherProviders = [{ id: 'owner', config: verifiedCfg('victimcorp.com') }];
    const res = await verifyProviderDomain({
      tenantId: 'tenant-b', userId: 'u', providerId: 'prov-b', domain: 'victimcorp.com',
      resolver: async () => [[txtValueFor('tkn')]],
    });
    expect(res.status).toBe('taken');
    expect(H.ops).not.toContain('update:sso_providers');
  });

  it('verify-domain fails without the TXT record and succeeds with it', async () => {
    const { verifyProviderDomain } = await import('@/lib/auth/sso/domain-claim');
    H.ownProvider = { config: unverifiedCfg('acme.com') };
    const miss = await verifyProviderDomain({
      tenantId: 't', userId: 'u', providerId: 'p', domain: 'acme.com', resolver: async () => [],
    });
    expect(miss).toMatchObject({ status: 'dns_mismatch', txt_host: '_nucrm-sso-challenge.acme.com', txt_value: 'nucrm-sso-verification=tkn' });

    const hit = await verifyProviderDomain({
      tenantId: 't', userId: 'u', providerId: 'p', domain: 'acme.com', resolver: async () => [[txtValueFor('tkn')]],
    });
    expect(hit.status).toBe('verified');
    expect(H.ops).toContain('update:sso_providers');
    expect(isDomainVerified(H.providerConfig, 'acme.com')).toBe(true);
  });

  it('verify-domain refuses a domain the provider does not list', async () => {
    const { verifyProviderDomain } = await import('@/lib/auth/sso/domain-claim');
    H.ownProvider = { config: unverifiedCfg('acme.com') };
    const res = await verifyProviderDomain({
      tenantId: 't', userId: 'u', providerId: 'p', domain: 'victimcorp.com', resolver: async () => [[txtValueFor('tkn')]],
    });
    expect(res.status).toBe('not_claimed');
  });
});

describe('login policy', () => {
  const base = { domainVerified: true, user: null, membershipStatus: null, otherActiveMemberships: 0 };
  const admin = { isSuperAdmin: true, deletedAt: null };
  const person = { isSuperAdmin: false, deletedAt: null };

  it('never signs in a super admin, verified domain or not, member or not', () => {
    for (const domainVerified of [true, false]) {
      for (const membershipStatus of [null, 'active']) {
        expect(decideSsoLogin({ ...base, domainVerified, user: admin, membershipStatus })).toEqual({ allow: false, reason: SSO_DENY.superAdmin });
      }
    }
  });

  it('unverified domain: no create, no link, no multi-workspace member', () => {
    expect(decideSsoLogin({ ...base, domainVerified: false }).allow).toBe(false);
    expect(decideSsoLogin({ ...base, domainVerified: false, user: person }).allow).toBe(false);
    expect(decideSsoLogin({ ...base, domainVerified: false, user: person, membershipStatus: 'invited' }).allow).toBe(false);
    expect(decideSsoLogin({ ...base, domainVerified: false, user: person, membershipStatus: 'active', otherActiveMemberships: 1 }))
      .toEqual({ allow: false, reason: SSO_DENY.otherWorkspaces });
    expect(decideSsoLogin({ ...base, domainVerified: false, user: person, membershipStatus: 'active' }))
      .toEqual({ allow: true, action: 'member' });
  });

  it('verified domain: creates or links ordinary users, refuses removed members and unverified emails', () => {
    expect(decideSsoLogin(base)).toEqual({ allow: true, action: 'create' });
    expect(decideSsoLogin({ ...base, user: person })).toEqual({ allow: true, action: 'link' });
    expect(decideSsoLogin({ ...base, user: person, membershipStatus: 'removed' }).allow).toBe(false);
    expect(decideSsoLogin({ ...base, user: person, emailVerifiedClaim: false }).allow).toBe(false);
    expect(decideSsoLogin({ ...base, user: { isSuperAdmin: false, deletedAt: new Date() } }).allow).toBe(false);
  });
});

describe('OIDC callback', () => {
  const callback = async () => {
    process.env['NEXT_PUBLIC_APP_URL'] = 'https://app.test';
    const { GET } = await import('@/app/api/auth/sso/callback/route');
    const res = await GET(new Request('https://app.test/api/auth/sso/callback?code=c&state=st') as never);
    return { status: res.status, location: res.headers.get('location') ?? '' };
  };

  it('tenant B\'s provider asserting a super admin\'s email: back to login, no session row', async () => {
    H.providerConfig = verifiedCfg('victimcorp.com');
    H.user = { id: 'super', isSuperAdmin: true, deletedAt: null };
    const res = await callback();
    expect(res.status).toBe(302);
    expect(res.location).toContain('/auth/login');
    expect(decodeURIComponent(res.location.replace(/\+/g, ' '))).toContain('Platform administrators');
    expect(H.ops.filter((o) => o.startsWith('insert:') || o.startsWith('update:'))).toEqual([]);
    expect(H.ops).not.toContain('cookie');
  });

  it('unverified domain refuses to link an existing account that is not a member', async () => {
    H.user = { id: 'victim', isSuperAdmin: false, deletedAt: null };
    const res = await callback();
    expect(res.location).toContain('/auth/login');
    expect(H.ops.filter((o) => o.startsWith('insert:') || o.startsWith('update:'))).toEqual([]);
  });

  it('unverified domain refuses to create an account', async () => {
    const res = await callback();
    expect(res.location).toContain('/auth/login');
    expect(H.ops).not.toContain('insert:users');
    expect(H.ops).not.toContain('insert:sessions');
  });

  it('unverified domain still signs in an existing single-workspace member', async () => {
    H.user = { id: 'member', isSuperAdmin: false, deletedAt: null };
    H.member = { id: 'm1', status: 'active' };
    const res = await callback();
    expect(res.location).toBe('https://app.test/tenant');
    expect(H.ops).toContain('insert:sessions');
    expect(H.ops).not.toContain('insert:tenant_members');
  });

  it('verified domain links an existing non-member with a least-privilege role', async () => {
    H.providerConfig = verifiedCfg('victimcorp.com');
    H.user = { id: 'employee', isSuperAdmin: false, deletedAt: null };
    const res = await callback();
    expect(res.location).toBe('https://app.test/tenant');
    expect(H.ops).toContain('insert:tenant_members');
    expect(H.ops).toContain('insert:sessions');
  });

  it('refuses when the IdP says the email is not verified', async () => {
    H.providerConfig = verifiedCfg('victimcorp.com');
    H.claims = { email: 'ceo@victimcorp.com', email_verified: false };
    const res = await callback();
    expect(res.location).toContain('/auth/login');
    expect(H.ops).not.toContain('insert:sessions');
  });
});
