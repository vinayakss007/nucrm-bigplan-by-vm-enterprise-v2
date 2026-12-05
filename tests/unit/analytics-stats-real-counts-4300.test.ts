/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4300 — the analytics summary must report the tenant's real counts.
 *
 * The route used to answer literal zeros without touching the database. This
 * test fails on that code (the response is the same zeros) because the mock's
 * row values are deliberately different from zero, and it also asserts the
 * handler actually executed a query instead of returning a constant.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  executed: [] as unknown[],
  rows: [{ totalContacts: 55, totalLeads: 25, totalDeals: 35 }] as Record<string, number>[],
}));

vi.mock('@/lib/db', () => ({
  withTenantDb: async (
    _tenantId: string,
    _userId: string,
    fn: (db: { execute: (q: unknown) => Promise<{ rows: Record<string, number>[] }> }) => Promise<unknown>,
  ) =>
    fn({
      execute: async (query: unknown) => {
        h.executed.push(query);
        return { rows: h.rows };
      },
    }),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T,>(fn: T) => fn }));
vi.mock('@/lib/api/read-rate-limit', () => ({ rateLimitRead: async () => null }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({
    userId: 'user-1',
    tenantId: 'tenant-1',
    isAdmin: true,
    isSuperAdmin: false,
    roleSlug: 'admin',
    permissions: { all: true },
  }),
  requirePerm: () => null,
}));
vi.mock('@/lib/errors-server', () => ({ logError: async () => {} }));

describe('#4300 analytics/stats returns live counts', () => {
  beforeEach(() => {
    h.executed.length = 0;
    h.rows = [{ totalContacts: 55, totalLeads: 25, totalDeals: 35 }];
  });

  it('passes the aggregate row through instead of returning zeros', async () => {
    const route = await import('../../app/api/tenant/analytics/stats/route');
    const res = await route.GET(
      new NextRequest('http://localhost/api/tenant/analytics/stats'),
      undefined as never,
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({ totalContacts: 55, totalLeads: 25, totalDeals: 35 });
    expect(h.executed).toHaveLength(1);
  });

  it('defaults to zero when the aggregate returns no row', async () => {
    h.rows = [];
    const route = await import('../../app/api/tenant/analytics/stats/route');
    const res = await route.GET(
      new NextRequest('http://localhost/api/tenant/analytics/stats'),
      undefined as never,
    );

    const body = await res.json();
    expect(body.data).toEqual({ totalContacts: 0, totalLeads: 0, totalDeals: 0 });
  });
});
