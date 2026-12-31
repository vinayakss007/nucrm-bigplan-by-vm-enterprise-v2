/**
 * #5402: three workspace currency settings existed. The general settings page
 * wrote `settings.currency`, the localization page wrote
 * `settings.localization.currency`, and POST /api/tenant/currency wrote
 * `settings.default_currency`, the only one invoices and quotes read (#5395).
 * Now all three writers store default_currency, and the reader falls back to
 * the old keys while default_currency is unset (no data migration).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { readFileSync } from 'node:fs';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { workspaceCurrencyFromSettings } from '@/lib/currency';

const TENANT = '11111111-1111-4111-8111-111111111111';

const H = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  updates: [] as Record<string, unknown>[],
  invalidated: [] as string[],
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: '11111111-1111-4111-8111-111111111111', isAdmin: true })),
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(() => null) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/db/cache', () => ({
  dbCache: vi.fn(),
  invalidateCache: vi.fn((k: string) => { H.invalidated.push(k); }),
}));
vi.mock('@/lib/db/rls', () => ({ setTenantContext: vi.fn() }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined), tenantMeta: () => ({}) }));
vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => {
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'where']) b[m] = () => b;
      b['limit'] = async () => [{ settings: H.settings, subdomain: null, customDomain: null, logoUrl: null, faviconUrl: null }];
      return b;
    },
    update: () => ({
      set: (values: Record<string, unknown>) => {
        H.updates.push(values);
        return { where: () => ({ returning: async () => [{ id: TENANT }] }) };
      },
    }),
  },
}));

const req = (path: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const sqlText = (v: unknown) => {
  const q = new PgDialect().sqlToQuery(v as SQL);
  return { sql: q.sql, params: q.params };
};

beforeEach(() => {
  H.settings = {};
  H.updates = [];
  H.invalidated = [];
});

describe('workspaceCurrencyFromSettings reads one key, with a fallback to the old ones', () => {
  it('default_currency wins over the old keys', () => {
    expect(workspaceCurrencyFromSettings({ default_currency: 'INR', currency: 'EUR', localization: { currency: 'GBP' } })).toBe('INR');
  });

  it('while default_currency is unset, localization.currency, then settings.currency', () => {
    expect(workspaceCurrencyFromSettings({ currency: 'EUR', localization: { currency: 'GBP' } })).toBe('GBP');
    expect(workspaceCurrencyFromSettings({ currency: 'EUR' })).toBe('EUR');
    expect(workspaceCurrencyFromSettings({ currency: 'EUR', localization: { currency: 'nope' } })).toBe('EUR');
    expect(workspaceCurrencyFromSettings({ localization: {} })).toBe('USD');
  });

  it('an invalid default_currency still gives USD, not an old key', () => {
    expect(workspaceCurrencyFromSettings({ default_currency: 'bogus', currency: 'EUR' })).toBe('USD');
  });
});

describe('general settings: PATCH /api/tenant/workspace stores default_currency', () => {
  const patch = async (body: unknown) => {
    const { PATCH } = await import('@/app/api/tenant/workspace/route');
    return PATCH(req('/api/tenant/workspace', 'PATCH', body)) as Promise<NextResponse>;
  };

  it('writes default_currency and drops the old top-level key', async () => {
    H.settings = { currency: 'EUR', timezone: 'UTC' };
    expect((await patch({ settings: { default_currency: 'INR' } })).status).toBe(200);
    expect(H.updates[0]!.settings).toEqual({ timezone: 'UTC', default_currency: 'INR' });
  });

  it('maps a legacy `currency` body to default_currency', async () => {
    expect((await patch({ settings: { currency: 'GBP' } })).status).toBe(200);
    expect(H.updates[0]!.settings).toEqual({ default_currency: 'GBP' });
  });

  it('keeps the old key as the fallback when no currency is written', async () => {
    H.settings = { currency: 'EUR' };
    expect((await patch({ settings: { autoInvoiceOnWon: true } })).status).toBe(200);
    expect(H.updates[0]!.settings).toEqual({ currency: 'EUR', autoInvoiceOnWon: true });
  });

  it('refuses a code invoices cannot be priced in', async () => {
    expect((await patch({ settings: { default_currency: 'XYZ' } })).status).toBe(400);
    expect(H.updates).toEqual([]);
  });

  it('the general page reads through the shared reader and posts default_currency', () => {
    const page = readFileSync('app/tenant/settings/general/page.tsx', 'utf8');
    expect(page).toContain('default_currency: workspaceCurrencyFromSettings(fetchedTenant.settings)');
    expect(page).toContain('settings:{...f.settings,default_currency:e.target.value}');
    expect(page).not.toMatch(/settings:\{\.\.\.f\.settings,currency:/);
  });
});

describe('localization: /api/tenant/admin/localization reads and writes default_currency', () => {
  it('GET reports the workspace currency, with the fallback', async () => {
    const { GET } = await import('@/app/api/tenant/admin/localization/route');
    H.settings = { default_currency: 'INR', localization: { currency: 'EUR', week_start: 'monday' } };
    let body = await (await GET(req('/api/tenant/admin/localization', 'GET'))).json();
    expect(body.localization.currency).toBe('INR');
    expect(body.localization.week_start).toBe('monday');

    H.settings = { localization: { currency: 'EUR' } };
    body = await (await GET(req('/api/tenant/admin/localization', 'GET'))).json();
    expect(body.localization.currency).toBe('EUR');
  });

  it('PATCH stores the currency in default_currency, not in localization', async () => {
    const { PATCH } = await import('@/app/api/tenant/admin/localization/route');
    const res = await PATCH(req('/api/tenant/admin/localization', 'PATCH', { localization: { currency: 'GBP', week_start: 'monday' } }));
    expect(res.status).toBe(200);
    const { sql, params } = sqlText(H.updates[0]!.settings);
    expect(sql).toContain("'{default_currency}'");
    expect(sql).toContain("- 'currency'");
    expect(params).toContain('GBP');
    expect(params).toContain(JSON.stringify({ week_start: 'monday' }));
    expect(H.invalidated).toContain(`workspace:${TENANT}`);
    expect((await res.json()).localization.currency).toBe('GBP');
  });

  it('PATCH without a currency leaves default_currency and the old key alone', async () => {
    const { PATCH } = await import('@/app/api/tenant/admin/localization/route');
    const res = await PATCH(req('/api/tenant/admin/localization', 'PATCH', { localization: { week_start: 'monday' } }));
    expect(res.status).toBe(200);
    const { sql } = sqlText(H.updates[0]!.settings);
    expect(sql).not.toContain('default_currency');
    expect(sql).not.toContain("- 'currency'");
  });

  it('PATCH refuses an unsupported code', async () => {
    const { PATCH } = await import('@/app/api/tenant/admin/localization/route');
    const res = await PATCH(req('/api/tenant/admin/localization', 'PATCH', { localization: { currency: 'XYZ' } }));
    expect(res.status).toBe(400);
    expect(H.updates).toEqual([]);
  });
});

describe('the currency settings page shares the reader', () => {
  it('GET /api/tenant/currency reads through workspaceCurrencyFromSettings', () => {
    const s = readFileSync('app/api/tenant/currency/route.ts', 'utf8');
    expect(s).toContain('return workspaceCurrencyFromSettings(t?.settings);');
    expect(s).toContain('invalidateCache(`workspace:${ctx.tenantId}`)');
  });
});
