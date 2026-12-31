/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Finder2 #8 — `POST /api/tenant/export` (the workspace-wide export) never
 * applied field_permissions, so "hide deals.amount from role X" was bypassed
 * by one call, and its activities export read the whole tenant.
 *
 * Field rules go through the real `stripRowForRead`, so aliases are real; the
 * restriction map per entity is set by each test.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const MINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const dialect = new PgDialect({} as never);

const h = vi.hoisted(() => ({
  wheres: [] as { sql: string; params: unknown[] }[],
  rows: [] as Record<string, unknown>[],
  restrictions: {} as Record<string, Record<string, string>>,
  projectedEntities: [] as string[],
}));

function makeBuilder() {
  const builder: Record<string, unknown> = {};
  let served = false;
  for (const m of ['from', 'leftJoin', 'innerJoin', 'orderBy', 'groupBy', 'limit']) builder[m] = () => builder;
  builder['offset'] = () => builder;
  builder['where'] = (predicate: unknown) => {
    const r = dialect.sqlToQuery(predicate as never);
    h.wheres.push({ sql: r.sql, params: r.params });
    return builder;
  };
  // The JSON path reads in chunks until one comes back short; serve the rows once.
  builder['then'] = (resolve: (v: unknown) => unknown) => {
    const out = served ? [] : h.rows;
    served = true;
    return resolve(out);
  };
  return builder;
}

const mockDb = { select: vi.fn(() => makeBuilder()) };
vi.mock('@/drizzle/db', () => ({ db: mockDb }));
vi.mock('@/lib/db', () => ({
  withTenantDb: async (_t: string, _u: string, fn: (db: unknown) => unknown) => fn(mockDb),
}));
vi.mock('@/lib/db/request-connection', () => ({ withoutPinnedConnection: (fn: () => unknown) => fn() }));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});
vi.mock('@/lib/rbac/enforce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rbac/enforce')>();
  return {
    ...actual,
    enforceFieldRead: vi.fn(async (_ctx: AuthContext, entity: string, rows: Record<string, unknown>[]) => {
      h.projectedEntities.push(entity);
      const rules = h.restrictions[entity];
      if (!rules) return rows;
      const map = new Map(Object.entries(rules)) as never;
      return rows.map((r) => actual.stripRowForRead(entity, map, r));
    }),
  };
});
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));
vi.mock('@/lib/import/limits', () => ({
  dataTransferRowLimit: async () => 50000,
  dataTransferLimitMessage: (entity: string, n: number) => `${entity} ${n}`,
}));
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));

const { requireAuth } = await import('@/lib/auth/middleware');
const route = await import('@/app/api/tenant/export/route');

function ctxWith(permissions: Record<string, boolean>): AuthContext {
  return { userId: MINE, tenantId: TENANT, roleSlug: 'rep', permissions, isAdmin: false, isSuperAdmin: false };
}
const REP = { 'settings.manage': true };
const ALL_VIEW = {
  ...REP,
  'contacts.view_all': true, 'deals.view_all': true, 'tasks.view_all': true,
  'leads.view_all': true, 'companies.view_all': true,
};

async function exportAs(ctx: AuthContext, body: Record<string, unknown>): Promise<Response> {
  vi.mocked(requireAuth).mockResolvedValue(ctx);
  return route.POST(new NextRequest('http://localhost/api/tenant/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), undefined as never) as Promise<Response>;
}

beforeEach(() => {
  h.wheres = [];
  h.projectedEntities = [];
  h.restrictions = { deals: { amount: 'none' }, contacts: { email: 'none' } };
  h.rows = [];
});

describe('POST /export applies field rules (finder2 #8)', () => {
  it('drops a restricted column from the CSV header and every row', async () => {
    h.rows = [
      { id: 'd1', title: 'Big', amount: '90000' },
      { id: 'd2', title: 'Small', amount: '10' },
    ];
    const res = await exportAs(ctxWith(REP), { entity: 'deals', format: 'csv' });
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toBe('id,title\nd1,Big\nd2,Small');
    expect(h.projectedEntities).toEqual(['deals']);
  });

  it('drops a restricted field from every JSON row', async () => {
    h.rows = [{ id: 'c1', firstName: 'A', email: 'a@x.com' }];
    const res = await exportAs(ctxWith(REP), { entity: 'contacts', format: 'json' });
    const body = JSON.parse(await res.text());
    expect(body.data).toEqual([{ id: 'c1', firstName: 'A' }]);
    expect(body.meta.total).toBe(1);
  });

  it('leaves unrestricted entities as they were', async () => {
    h.rows = [{ id: 't1', title: 'Call' }];
    const res = await exportAs(ctxWith(REP), { entity: 'tasks', format: 'csv' });
    expect(await res.text()).toBe('id,title\nt1,Call');
  });
});

describe('POST /export scopes activities (finder2 #8)', () => {
  it('a rep gets their own activities and those on records they own, not the tenant', async () => {
    await exportAs(ctxWith(REP), { entity: 'activities', format: 'csv' });
    const w = h.wheres[0]!;
    expect(w.sql).toContain('"activities"."deleted_at" is null');
    expect(w.sql).toContain('"activities"."user_id" = $');
    expect(w.sql).toMatch(/"activities"\."entity_id" in \(select "contacts"\."id" from "contacts" where "contacts"\."tenant_id" = \$\d+ and \("contacts"\."assigned_to" = \$\d+ or "contacts"\."created_by" = \$\d+\)\)/);
    expect(w.sql).toMatch(/"activities"\."entity_id" in \(select "deals"\."id" from "deals"/);
    expect(w.params.filter((p) => p === MINE).length).toBeGreaterThanOrEqual(11);
  });

  it('a holder of every view_all right reads the tenant-wide feed', async () => {
    await exportAs(ctxWith(ALL_VIEW), { entity: 'activities', format: 'csv' });
    const w = h.wheres[0]!;
    expect(w.sql).not.toContain('"user_id"');
    expect(w.params).toEqual([TENANT]);
  });

  it('a view_all right lifts only that parent type', async () => {
    await exportAs(ctxWith({ ...REP, 'contacts.view_all': true }), { entity: 'activities', format: 'csv' });
    const w = h.wheres[0]!;
    expect(w.sql).not.toMatch(/select "contacts"\."id"/);
    expect(w.sql).toMatch(/select "deals"\."id"/);
  });
});
