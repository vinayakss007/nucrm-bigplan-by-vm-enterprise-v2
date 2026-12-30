/**
 * #5061 (API audit M9): GET /api/tenant/admin/at-risk returned `db.select()`
 * rows as-is, so every rule carried `tenantId`. The response keeps its bare
 * array shape and drops the tenant key, like POST already did.
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ROWS = [
  { id: 'r1', tenantId: TENANT, maxDaysIdle: 14, description: 'Idle', active: true },
  { id: 'r2', tenantId: TENANT, maxDaysIdle: 30, description: 'Stuck', active: false },
];

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: '11111111-1111-4111-8111-111111111111', isAdmin: true })),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ orderBy: async () => ROWS }) }) }),
  },
}));

describe('GET /api/tenant/admin/at-risk omits the tenant key (#5061)', () => {
  it('returns the rules as a bare array without tenantId', async () => {
    const { GET } = await import('@/app/api/tenant/admin/at-risk/route');
    const res = await GET(new NextRequest('http://localhost/api/tenant/admin/at-risk'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>[];
    expect(Array.isArray(body)).toBe(true);
    expect(body.map((r) => r.id)).toEqual(['r1', 'r2']);
    for (const row of body) {
      expect(row).not.toHaveProperty('tenantId');
      expect(row).not.toHaveProperty('tenant_id');
    }
    expect(JSON.stringify(body)).not.toContain(TENANT);
  });
});
