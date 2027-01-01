/**
 * H3 (API audit): PATCH /api/tenant/workspace shallow-merged any `settings`
 * keys (login_policy, ai_providers, allowedOrigins, limitOverrides, ...) and
 * wrote subdomain, custom_domain and logo_url with no checks. These tests
 * drive the handler and assert the allow-list and the format/uniqueness rules.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { brandingUrlProblem, customDomainProblem, subdomainProblem } from '@/lib/security/workspace-domains';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';

const H = vi.hoisted(() => ({
  isAdmin: true,
  current: {} as Record<string, unknown>,
  /** Row returned by the uniqueness lookup (another tenant holding the value). */
  taken: null as { id: string } | null,
  selects: 0,
  updates: [] as Record<string, unknown>[],
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: '11111111-1111-4111-8111-111111111111', isAdmin: H.isAdmin })),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/db/cache', () => ({ dbCache: vi.fn(), invalidateCache: vi.fn() }));
vi.mock('@/lib/db/rls', () => ({ setTenantContext: vi.fn() }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => {
      const n = H.selects++;
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'where']) b[m] = () => b;
      // First select reads the tenant's current row; later ones are uniqueness lookups.
      b['limit'] = async () => (n === 0 ? [H.current] : H.taken ? [H.taken] : []);
      return b;
    },
    update: () => ({
      set: (values: Record<string, unknown>) => {
        H.updates.push(values);
        return { where: () => ({ returning: async () => [{ id: TENANT, ...values }] }) };
      },
    }),
  },
}));

const patch = async (body: unknown) => {
  const { PATCH } = await import('@/app/api/tenant/workspace/route');
  return PATCH(
    new NextRequest('http://localhost/api/tenant/workspace', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  ) as Promise<NextResponse>;
};

beforeEach(() => {
  H.isAdmin = true;
  H.current = { settings: { timezone: 'UTC', login_policy: { mode: 'sso' } }, subdomain: null, customDomain: null, logoUrl: null, faviconUrl: null };
  H.taken = null;
  H.selects = 0;
  H.updates = [];
});

describe('PATCH /api/tenant/workspace settings allow-list (H3)', () => {
  it('still requires an admin', async () => {
    H.isAdmin = false;
    expect((await patch({ name: 'X' })).status).toBe(403);
  });

  it('merges the allowed keys over the stored settings, keeping keys owned by other routes', async () => {
    const res = await patch({ settings: { timezone: 'Europe/Berlin', currency: 'EUR', autoInvoiceOnWon: true } });
    expect(res.status).toBe(200);
    expect(H.updates[0]!.settings).toEqual({
      // #5402: the legacy `currency` key is stored as default_currency.
      timezone: 'Europe/Berlin', default_currency: 'EUR', autoInvoiceOnWon: true, login_policy: { mode: 'sso' },
    });
  });

  it.each(['login_policy', 'ai_providers', 'allowedOrigins', 'limitOverrides', 'picklists'])(
    'refuses the %s key with 400 and writes nothing',
    async (key) => {
      const res = await patch({ settings: { [key]: { anything: true } } });
      expect(res.status).toBe(400);
      expect(H.updates).toEqual([]);
    },
  );

  it('refuses a bad time zone, currency or flag type', async () => {
    expect((await patch({ settings: { timezone: 'Mars/Olympus' } })).status).toBe(400);
    expect((await patch({ settings: { currency: 'euro' } })).status).toBe(400);
    expect((await patch({ settings: { autoInvoiceOnWon: 'yes' } })).status).toBe(400);
    expect(H.updates).toEqual([]);
  });

  it('refuses a non-hex primary colour and an empty name', async () => {
    expect((await patch({ primary_color: 'red;background:url(x)' })).status).toBe(400);
    expect((await patch({ name: '  ' })).status).toBe(400);
  });
});

describe('PATCH /api/tenant/workspace subdomain and custom domain (H3)', () => {
  it('lowercases and stores a valid free subdomain', async () => {
    const res = await patch({ subdomain: 'Acme-Sales' });
    expect(res.status).toBe(200);
    expect(H.updates[0]!.subdomain).toBe('acme-sales');
  });

  it('refuses a reserved or malformed subdomain', async () => {
    expect((await patch({ subdomain: 'admin' })).status).toBe(400);
    expect((await patch({ subdomain: 'a_b' })).status).toBe(400);
    expect((await patch({ subdomain: '-ab' })).status).toBe(400);
    expect(H.updates).toEqual([]);
  });

  it('refuses a subdomain another workspace holds with 409', async () => {
    H.taken = { id: OTHER_TENANT };
    expect((await patch({ subdomain: 'acme' })).status).toBe(409);
    expect(H.updates).toEqual([]);
  });

  it('accepts the workspace re-sending its own stored value unchanged', async () => {
    H.current = { ...H.current, subdomain: 'app' };
    const res = await patch({ subdomain: 'app', name: 'Renamed' });
    expect(res.status).toBe(200);
  });

  it('clears subdomain and custom domain on an empty string', async () => {
    const res = await patch({ subdomain: '', custom_domain: '' });
    expect(res.status).toBe(200);
    expect(H.updates[0]).toMatchObject({ subdomain: null, customDomain: null });
  });

  it('stores a valid custom domain and refuses platform hosts, IPs and junk', async () => {
    expect((await patch({ custom_domain: 'CRM.Example.com.' })).status).toBe(200);
    expect(H.updates[0]!.customDomain).toBe('crm.example.com');
    for (const bad of ['evil.nucrm.io', 'localhost', '10.0.0.1', 'no_tld', 'a..b.com', 'x.com/path']) {
      expect((await patch({ custom_domain: bad })).status, bad).toBe(400);
    }
  });

  it('refuses a custom domain another workspace holds with 409', async () => {
    H.taken = { id: OTHER_TENANT };
    expect((await patch({ custom_domain: 'crm.example.com' })).status).toBe(409);
  });
});

describe('PATCH /api/tenant/workspace branding URLs (H3)', () => {
  it('accepts this workspace upload path and an https URL', async () => {
    expect((await patch({ logo_url: `/api/public/branding/${TENANT}/${'a'.repeat(32)}.png` })).status).toBe(200);
    expect((await patch({ favicon_url: 'https://cdn.example.com/f.ico' })).status).toBe(200);
  });

  it.each([
    'javascript:alert(1)',
    'http://example.com/logo.png',
    'data:image/png;base64,AAAA',
    `/api/public/branding/${OTHER_TENANT}/logo.png`,
    `/api/public/branding/${TENANT}/../x.png`,
    'https://user:pw@example.com/logo.png',
  ])('refuses logo_url %s', async (url) => {
    expect((await patch({ logo_url: url })).status).toBe(400);
    expect(H.updates).toEqual([]);
  });
});

describe('workspace-domains helpers', () => {
  it('rejects consecutive hyphens and over-long subdomains', () => {
    expect(subdomainProblem('ab--cd')).not.toBeNull();
    expect(subdomainProblem('a'.repeat(64))).not.toBeNull();
    expect(subdomainProblem('acme')).toBeNull();
  });

  it('rejects the APP_URL host as a custom domain', () => {
    vi.stubEnv('APP_URL', 'https://crm.mycompany.test');
    expect(customDomainProblem('crm.mycompany.test')).not.toBeNull();
    expect(customDomainProblem('tenant.crm.mycompany.test')).not.toBeNull();
    vi.unstubAllEnvs();
  });

  it('accepts only same-tenant upload paths', () => {
    expect(brandingUrlProblem(`/api/public/branding/${TENANT}/x.png`, TENANT)).toBeNull();
    expect(brandingUrlProblem('/etc/passwd', TENANT)).not.toBeNull();
  });
});
