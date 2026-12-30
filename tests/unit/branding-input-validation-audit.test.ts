/**
 * Branding audit: PUT /api/tenant/branding stored logoUrl, faviconUrl and
 * customDomain verbatim. These tests drive the handler and assert it now
 * applies the lib/security/workspace-domains.ts rules (https or this
 * workspace's upload path for images; syntax, no IP / platform host and
 * uniqueness for the custom domain) and keeps the hex-only colour rule.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';

const H = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
  /** Row returned by the uniqueness lookup (another tenant holding the domain). */
  taken: null as { id: string } | null,
  selects: 0,
  updates: [] as Record<string, unknown>[],
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: '11111111-1111-4111-8111-111111111111' })),
  can: vi.fn(() => true),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(() => undefined) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/branding', () => ({ getBrandingForTenant: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/drizzle/db', () => {
  const select = (fields: Record<string, unknown> = {}) => {
    const n = H.selects++;
    const keys = Object.keys(fields).join(',');
    const b: Record<string, unknown> = {};
    for (const m of ['from', 'where']) b[m] = () => b;
    // The first select reads the tenant's current row; a select of only `id` is the
    // domain uniqueness lookup; the rest are the transaction's concurrency reads.
    b['limit'] = async () =>
      n === 0 ? [H.current] : keys === 'id' ? (H.taken ? [H.taken] : []) : [{ updatedAt: new Date(), settings: {} }];
    return b;
  };
  const update = () => ({
    set: (values: Record<string, unknown>) => {
      H.updates.push(values);
      return { where: () => ({ returning: async () => [{ id: TENANT }] }) };
    },
  });
  const db = { select, update, transaction: async (fn: (tx: unknown) => unknown) => fn({ select, update }) };
  return { db };
});

const put = async (body: unknown) => {
  const { PUT } = await import('@/app/api/tenant/branding/route');
  return PUT(
    new NextRequest('http://localhost/api/tenant/branding', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  ) as Promise<NextResponse>;
};

beforeEach(() => {
  H.current = { logoUrl: null, faviconUrl: null, customDomain: null };
  H.taken = null;
  H.selects = 0;
  H.updates = [];
});

describe('PUT /api/tenant/branding image URLs', () => {
  it.each([
    ['javascript:alert(1)'],
    ['http://cdn.example.com/logo.png'],
    ['data:image/svg+xml,<svg onload=alert(1)>'],
    ['https://user:pw@cdn.example.com/logo.png'],
  ])('refuses logoUrl %s', async (logoUrl) => {
    const res = await put({ logoUrl });
    expect(res.status).toBe(400);
    expect(H.updates).toHaveLength(0);
  });

  it("refuses another workspace's upload path as faviconUrl", async () => {
    const res = await put({ faviconUrl: `/api/public/branding/${OTHER_TENANT}/abc.png` });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(JSON.stringify(body)).toContain('faviconUrl');
    expect(H.updates).toHaveLength(0);
  });

  it('refuses a path traversal out of this workspace upload folder', async () => {
    const res = await put({ logoUrl: `/api/public/branding/${TENANT}/../${OTHER_TENANT}/a.png` });
    expect(res.status).toBe(400);
  });

  it('accepts an https URL and this workspace upload path', async () => {
    const res = await put({
      logoUrl: 'https://cdn.example.com/logo.png',
      faviconUrl: `/api/public/branding/${TENANT}/0123abcd.png`,
    });
    expect(res.status).toBe(200);
    expect(H.updates[0]).toMatchObject({
      logoUrl: 'https://cdn.example.com/logo.png',
      faviconUrl: `/api/public/branding/${TENANT}/0123abcd.png`,
    });
  });

  it('keeps an unchanged legacy value saveable and clears with an empty string', async () => {
    H.current = { logoUrl: 'http://legacy.example.com/l.png', faviconUrl: null, customDomain: null };
    const res = await put({ logoUrl: 'http://legacy.example.com/l.png', faviconUrl: '' });
    expect(res.status).toBe(200);
    expect(H.updates[0]).toMatchObject({ logoUrl: 'http://legacy.example.com/l.png', faviconUrl: null });
  });
});

describe('PUT /api/tenant/branding customDomain', () => {
  it.each([['10.0.0.1'], ['localhost'], ['nucrm.io'], ['app.nucrm.io'], ['bad_domain.com'], ['https://crm.example.com']])(
    'refuses %s',
    async (customDomain) => {
      const res = await put({ customDomain });
      expect(res.status).toBe(400);
      expect(H.updates).toHaveLength(0);
    },
  );

  it('refuses a domain another workspace already uses', async () => {
    H.taken = { id: OTHER_TENANT };
    const res = await put({ customDomain: 'crm.example.com' });
    expect(res.status).toBe(409);
    expect(H.updates).toHaveLength(0);
  });

  it('accepts a free domain, lower-cased without the trailing dot', async () => {
    const res = await put({ customDomain: 'CRM.Example.com.' });
    expect(res.status).toBe(200);
    expect(H.updates[0]).toMatchObject({ customDomain: 'crm.example.com' });
  });
});

describe('PUT /api/tenant/branding colours', () => {
  it.each([['red'], ['#12345'], ['#1234567'], ['#zzzzzz'], ['#123456;}</style><script>']])(
    'refuses primaryColor %s',
    async (primaryColor) => {
      const res = await put({ primaryColor });
      expect(res.status).toBe(400);
      expect(H.updates).toHaveLength(0);
    },
  );

  it('refuses a non-hex secondaryColor', async () => {
    const res = await put({ secondaryColor: 'url(javascript:alert(1))' });
    expect(res.status).toBe(400);
  });

  it('accepts 6-digit hex colours', async () => {
    const res = await put({ primaryColor: '#7c3aed', secondaryColor: '#000000', accentColor: '#AbCdEf' });
    expect(res.status).toBe(200);
    expect(H.updates[0]).toMatchObject({ primaryColor: '#7c3aed' });
  });
});
