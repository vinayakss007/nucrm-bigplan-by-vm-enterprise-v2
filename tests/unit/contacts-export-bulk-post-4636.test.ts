/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4636 — the bulk "Export" action in the contacts list POSTs the selected ids
 * to /api/tenant/contacts/export, but the route only answered GET, so the
 * button always ended in "Export failed" (405).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ID_A = '33333333-3333-4333-8333-333333333333';
const ID_B = '44444444-4444-4444-8444-444444444444';

const h = vi.hoisted(() => ({
  generateExportData: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('@/lib/db/request-connection', () => ({
  withPinnedConnection: <T>(fn: () => Promise<T>): Promise<T> => fn(),
  getPinnedClient: () => undefined,
}));

vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return {
    ...actual,
    requireAuth: vi.fn(async () => ({
      tenantId: TENANT, userId: USER, isAdmin: true, isSuperAdmin: false,
    })),
    requirePerm: vi.fn(() => null),
  };
});

vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldRead: vi.fn(async (_ctx: unknown, _entity: unknown, data: unknown) => data),
}));

vi.mock('@/lib/export', () => ({
  generateExportData: h.generateExportData,
  ExportLimitError: class ExportLimitError extends Error {},
}));

vi.mock('@/lib/errors-server', () => ({ logError: h.logError }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/tenant/contacts/export (#4636)', () => {
  it('exports the posted ids through the same pipeline as GET', async () => {
    h.generateExportData.mockResolvedValue('first_name\nAda');
    const { POST } = await import('@/app/api/tenant/contacts/export/route');

    const request = new Request('http://localhost/api/tenant/contacts/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [ID_A, ID_B] }),
    });
    const res = await POST(request as never);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(await res.text()).toBe('first_name\nAda');
    expect(h.generateExportData).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: TENANT,
      entityType: 'contacts',
      ids: [ID_A, ID_B],
    }));
  });

  it('refuses an empty selection instead of exporting the whole tenant', async () => {
    const { POST } = await import('@/app/api/tenant/contacts/export/route');

    const request = new Request('http://localhost/api/tenant/contacts/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [] }),
    });
    const res = await POST(request as never);

    expect(res.status).toBe(400);
    expect(h.generateExportData).not.toHaveBeenCalled();
  });

  it('refuses an id that is not a uuid', async () => {
    const { POST } = await import('@/app/api/tenant/contacts/export/route');

    const request = new Request('http://localhost/api/tenant/contacts/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: ['not-a-uuid'] }),
    });
    const res = await POST(request as never);

    expect(res.status).toBe(400);
    expect(h.generateExportData).not.toHaveBeenCalled();
  });
});
