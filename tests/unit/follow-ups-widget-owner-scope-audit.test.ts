/**
 * Flow review: the dashboard Follow Ups widget listed and counted the whole
 * team's follow-ups for every member, from one workspace-wide cache entry.
 * Without tasks.view_all it now shows the caller's own (assigned_to), with a
 * per-user cache key, as GET /api/tenant/next-actions does.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const H = vi.hoisted(() => ({ perms: {} as Record<string, boolean>, where: null as unknown, cacheKey: '' as string | undefined }));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'rep-1', tenantId: 't1', isAdmin: false, permissions: H.perms })),
  can: (ctx: { permissions: Record<string, boolean> }, p: string) => ctx.permissions[p] === true,
}));
vi.mock('@/lib/api/owner-scope', () => ({
  ownerCacheKey: (ctx: { permissions: Record<string, boolean>; userId: string }, p: string) => (ctx.permissions[p] ? 'tenant' : ctx.userId),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn, isPoolSaturationError: () => false }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined), tenantMeta: () => ({}) }));
vi.mock('@/lib/dashboard/widget-cache', () => ({
  withCache: async (_t: string, _k: string, _ttl: number, fn: () => Promise<Response>, key?: string) => { H.cacheKey = key; return fn(); },
}));
vi.mock('@/drizzle/db', () => ({
  db: {
    select: (cols: Record<string, unknown>) => ({
      from: () => ({
        where: (w: unknown) => { H.where = { w, cols }; return { orderBy: () => ({ limit: async () => [] }) }; },
      }),
    }),
  },
}));

const render = (v: unknown) => new PgDialect().sqlToQuery(v as SQL);

beforeEach(() => { H.perms = {}; H.where = null; H.cacheKey = undefined; });

async function call() {
  const { GET } = await import('@/app/api/tenant/dashboard/widgets/follow-ups/route');
  return (GET as unknown as (r: NextRequest) => Promise<Response>)(new NextRequest('http://localhost/api/tenant/dashboard/widgets/follow-ups'));
}

describe('the follow-ups widget is the caller\'s own without tasks.view_all', () => {
  it('a rep: list, counts and cache key are scoped to them', async () => {
    expect((await call()).status).toBe(200);
    const { w, cols } = H.where as { w: unknown; cols: Record<string, unknown> };
    const where = render(w);
    expect(where.sql).toContain('"assigned_to" = $');
    expect(where.params).toContain('rep-1');
    for (const k of ['todayCount', 'overdueCount', 'totalPending']) {
      const q = render(cols[k]);
      expect(q.sql, k).toContain('f.assigned_to = $');
      expect(q.params, k).toContain('rep-1');
    }
    expect(H.cacheKey).toBe('rep-1');
  });

  it('a view_all role sees the workspace and shares the tenant cache entry', async () => {
    H.perms = { 'tasks.view_all': true };
    expect((await call()).status).toBe(200);
    const { w, cols } = H.where as { w: unknown; cols: Record<string, unknown> };
    expect(render(w).sql).not.toContain('"assigned_to"');
    expect(render(cols['totalPending']).sql).not.toContain('assigned_to');
    expect(H.cacheKey).toBe('tenant');
  });
});
