/**
 * #5402 follow-up: the super-admin tenant settings page edited
 * `settings.localization.currency`, a key nothing prices in once
 * `default_currency` is set. GET /api/superadmin/tenant-settings now reports
 * the effective workspace currency, and PATCH stores a supplied currency in
 * `default_currency` instead of inside `localization`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';

const H = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  updates: [] as Record<string, unknown>[],
  audits: [] as Record<string, unknown>[],
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'sa1', tenantId: TENANT, isSuperAdmin: true, user: { email: 'sa@example.com' } })),
}));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(async () => null) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/audit/super-admin', () => ({
  logSuperAdminAction: vi.fn(async (a: Record<string, unknown>) => { H.audits.push(a); }),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined), tenantMeta: () => ({}) }));
vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => {
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'where']) b[m] = () => b;
      b['limit'] = async () => [{ id: TENANT, name: 'Acme', settings: H.settings }];
      // the member count query awaits the builder after .where()
      b['then'] = (res: (v: unknown) => void) => res([{ c: 1 }]);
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

const { GET, PATCH } = await import('@/app/api/superadmin/tenant-settings/route');

const patch = (settings: Record<string, unknown>) =>
  PATCH(new NextRequest('http://localhost/api/superadmin/tenant-settings', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tenant_id: TENANT, settings }),
  }));

const get = () => GET(new NextRequest(`http://localhost/api/superadmin/tenant-settings?tenant_id=${TENANT}`));

beforeEach(() => {
  H.settings = {};
  H.updates = [];
  H.audits = [];
});

describe('PATCH stores the workspace currency in default_currency', () => {
  it('moves localization.currency to default_currency and keeps the rest of localization', async () => {
    H.settings = { localization: { timezone: 'UTC', currency: 'EUR' }, default_currency: 'USD' };
    const res = await patch({ localization: { timezone: 'Asia/Kolkata', currency: 'inr' } });
    expect(res.status).toBe(200);
    const stored = H.updates[0]!['settings'] as Record<string, unknown>;
    expect(stored['default_currency']).toBe('INR');
    expect(stored['localization']).toEqual({ timezone: 'Asia/Kolkata' });
    expect((H.audits[0]!['metadata'] as { changes: string[] }).changes).toEqual(['localization', 'default_currency']);
  });

  it('rejects an unsupported currency and writes nothing', async () => {
    const res = await patch({ localization: { currency: 'ZZZ' } });
    expect(res.status).toBe(400);
    expect(H.updates).toEqual([]);
  });

  it('an empty currency leaves default_currency alone', async () => {
    H.settings = { default_currency: 'GBP' };
    const res = await patch({ localization: { timezone: 'UTC', currency: '' } });
    expect(res.status).toBe(200);
    const stored = H.updates[0]!['settings'] as Record<string, unknown>;
    expect(stored['default_currency']).toBe('GBP');
    expect(stored['localization']).toEqual({ timezone: 'UTC' });
  });
});

describe('GET reports the effective workspace currency', () => {
  it('shows default_currency, not a stale localization.currency', async () => {
    H.settings = { localization: { timezone: 'UTC', currency: 'EUR' }, default_currency: 'INR' };
    const body = await (await get()).json();
    expect(body.settings.localization).toEqual({ timezone: 'UTC', currency: 'INR' });
  });

  it('shows platform defaults (null) when nothing is stored', async () => {
    const body = await (await get()).json();
    expect(body.settings.localization).toBeNull();
  });

  it('a workspace with only default_currency still shows it', async () => {
    H.settings = { default_currency: 'JPY' };
    const body = await (await get()).json();
    expect(body.settings.localization).toEqual({ currency: 'JPY' });
  });
});
