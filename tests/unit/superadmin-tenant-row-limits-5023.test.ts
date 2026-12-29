import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * #5023: super admin can read and raise a workspace's bulk import/export row
 * caps from the tenant limits panel. The caps are stored in tenants.metadata,
 * which is what dataTransferRowLimit() (lib/import/limits.ts) enforces.
 */

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

const h = vi.hoisted(() => ({
  tenant: null as null | { planId: string; settings: Record<string, unknown>; metadata: Record<string, unknown> },
  updates: [] as Record<string, unknown>[],
  audit: vi.fn(async () => true),
  superAdmin: true,
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'admin-1', isSuperAdmin: h.superAdmin, user: { email: 'a@example.com' } })),
}));
vi.mock('@/lib/db/request-connection', () => ({ withPinnedConnection: vi.fn(async (fn: () => unknown) => fn()) }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(async () => null) }));
vi.mock('@/lib/audit/super-admin', () => ({ logSuperAdminAction: h.audit }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => {}) }));
vi.mock('@/drizzle/db', () => ({
  db: {
    query: {
      tenants: { findFirst: vi.fn(async () => h.tenant) },
      planLimits: { findFirst: vi.fn(async () => null) },
      plans: { findFirst: vi.fn(async () => ({ maxUsers: 5, maxContacts: 1000 })) },
    },
    update: vi.fn(() => ({
      set: vi.fn((values: Record<string, unknown>) => {
        h.updates.push(values);
        return { where: vi.fn(() => ({ returning: vi.fn(async () => [{ id: TENANT_ID }]) })) };
      }),
    })),
  },
}));

const ctx = { params: Promise.resolve({ id: TENANT_ID }) };
const url = `http://localhost/api/superadmin/tenants/${TENANT_ID}/limits`;

async function get() {
  const { GET } = await import('@/app/api/superadmin/tenants/[id]/limits/route');
  return await GET(new NextRequest(url), ctx);
}
async function patch(body: unknown) {
  const { PATCH } = await import('@/app/api/superadmin/tenants/[id]/limits/route');
  return await PATCH(new NextRequest(url, { method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), ctx);
}

beforeEach(() => {
  h.tenant = { planId: 'free', settings: {}, metadata: {} };
  h.updates = [];
  h.audit.mockClear();
  h.superAdmin = true;
});

describe('tenant row limits (#5023)', () => {
  it('reports the deployment defaults when no override is set', async () => {
    const { DEFAULT_IMPORT_ROW_LIMIT, DEFAULT_EXPORT_ROW_LIMIT } = await import('@/lib/import/limits');
    const body = await (await get()).json();
    expect(body.data.importRowLimit).toEqual({ planDefault: DEFAULT_IMPORT_ROW_LIMIT, override: null, effective: DEFAULT_IMPORT_ROW_LIMIT });
    expect(body.data.exportRowLimit).toEqual({ planDefault: DEFAULT_EXPORT_ROW_LIMIT, override: null, effective: DEFAULT_EXPORT_ROW_LIMIT });
  });

  it('reports the override that dataTransferRowLimit enforces, including the legacy shared key', async () => {
    h.tenant!.metadata = { import_row_limit: 25000, data_transfer_row_limit: 9000 };
    const body = await (await get()).json();
    expect(body.data.importRowLimit.effective).toBe(25000);
    expect(body.data.exportRowLimit.effective).toBe(9000);
  });

  it('raises a limit by writing tenants.metadata and audits the change', async () => {
    h.tenant!.metadata = { other: 'kept' };
    const res = await patch({ importRowLimit: 50000 });
    expect(res.status).toBe(200);
    expect(h.updates[0]!.metadata).toEqual({ other: 'kept', import_row_limit: 50000 });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ rowLimitChanges: { importRowLimit: { from: null, to: 50000 } } }),
    }));
  });

  it('clears an override back to the default', async () => {
    h.tenant!.metadata = { export_row_limit: 20000 };
    const res = await patch({ exportRowLimit: 'null' });
    expect(res.status).toBe(200);
    expect(h.updates[0]!.metadata).toEqual({});
  });

  it('refuses 0, negatives and fractions, which would silently fall back to the default', async () => {
    for (const bad of [0, -5, 1.5, 'abc']) {
      const res = await patch({ importRowLimit: bad });
      expect(res.status, String(bad)).toBe(400);
    }
    expect(h.updates).toHaveLength(0);
  });

  it('is super admin only', async () => {
    h.superAdmin = false;
    expect((await patch({ importRowLimit: 50000 })).status).toBe(403);
    expect(h.updates).toHaveLength(0);
  });
});
