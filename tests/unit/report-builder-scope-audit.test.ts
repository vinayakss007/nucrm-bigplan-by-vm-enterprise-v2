/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Finder2 #3 — the report endpoints ignored owner scope and field permissions.
 *
 * `POST /reports/run` (and saved-report runs, which share its executor),
 * `GET /reports?type=` and `POST /reports/builder` checked `reports.view` and
 * then read the whole tenant: a rep without `contacts.view_all` got every
 * contact, a role with `amount` hidden got deal amounts, and a filter on a
 * hidden field answered yes/no questions about it.
 *
 * The caller here is a `rep` with no `view_all` right and two field rules:
 * contacts.email = none, deals.amount = none. Field rules go through the real
 * `stripRowForRead`, so the aliases (`value` is `amount`) are the real ones.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ME = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({
  wheres: [] as unknown[],
  selections: [] as unknown[],
  executed: [] as unknown[],
  rows: [] as Record<string, unknown>[],
  restrictions: {} as Record<string, Record<string, string>>,
}));

vi.mock('@/drizzle/db', () => {
  const chain: Record<string, unknown> = {
    from: () => chain,
    leftJoin: () => chain,
    where: (w: unknown) => { h.wheres.push(w); return chain; },
    groupBy: () => chain,
    orderBy: () => chain,
    limit: () => chain,
    then: (res?: (v: unknown) => unknown, rej?: (r: unknown) => unknown) => Promise.resolve(h.rows).then(res, rej),
  };
  return {
    db: {
      select: (fields: unknown) => { h.selections.push(fields); return chain; },
      execute: async (q: unknown) => { h.executed.push(q); return { rows: [] }; },
    },
  };
});
vi.mock('@/lib/rbac/enforce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rbac/enforce')>();
  return {
    ...actual,
    enforceFieldRead: vi.fn(async (ctx: AuthContext, entity: string, rows: Record<string, unknown>[]) => {
      if (ctx.isSuperAdmin) return rows;
      const rules = h.restrictions[entity];
      if (!rules) return rows;
      const map = new Map(Object.entries(rules)) as never;
      return rows.map((r) => actual.stripRowForRead(entity, map, r));
    }),
  };
});
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn().mockResolvedValue(undefined) }));

const { requireAuth } = await import('@/lib/auth/middleware');
const { runReportForTenant } = await import('@/app/api/tenant/reports/run/route');
const reportsRoute = await import('@/app/api/tenant/reports/route');
const builderRoute = await import('@/app/api/tenant/reports/builder/route');

const dialect = new PgDialect();
const render = (w: unknown) => dialect.sqlToQuery(w as never);

const rep: AuthContext = {
  userId: ME, tenantId: TENANT, roleSlug: 'rep',
  permissions: { 'reports.view': true }, isAdmin: false, isSuperAdmin: false,
};
const manager: AuthContext = {
  ...rep, roleSlug: 'manager',
  permissions: { 'reports.view': true, 'contacts.view_all': true, 'deals.view_all': true },
};

beforeEach(() => {
  h.wheres = []; h.selections = []; h.executed = [];
  h.rows = [];
  h.restrictions = { contacts: { email: 'none' }, deals: { amount: 'none' } };
  vi.mocked(requireAuth).mockResolvedValue(rep);
});

const OWNER = (table: string) => new RegExp(`\\("${table}"\\."assigned_to" = \\$\\d+ or "${table}"\\."created_by" = \\$\\d+\\)`, 'i');

describe('POST /reports/run executor (finder2 #3)', () => {
  it('narrows a rep to their own contacts, hides archived ones, and strips restricted fields', async () => {
    h.rows = [{ first_name: 'A', email: 'a@x.com', phone: '1' }];
    const out = await runReportForTenant(rep, { report_type: 'contacts' });
    expect('rows' in out && out.rows).toEqual([{ first_name: 'A', phone: '1' }]);
    const q = render(h.wheres[0]);
    expect(q.sql).toMatch(OWNER('contacts'));
    expect(q.params).toContain(ME);
    expect(q.sql).toContain('"contacts"."is_archived" = $');
  });

  it('leaves a view_all holder unscoped', async () => {
    await runReportForTenant(manager, { report_type: 'contacts' });
    expect(render(h.wheres[0]).sql).not.toMatch(OWNER('contacts'));
  });

  it('refuses a filter on a restricted field (400) instead of running it', async () => {
    const out = await runReportForTenant(rep, { report_type: 'contacts', filters: { email: { op: 'contains', value: '@acme' } } });
    expect(out).toMatchObject({ status: 400 });
    expect('error' in out && out.error).toContain("'email'");
    expect(h.selections).toHaveLength(0);
  });

  it('refuses a deals filter on an alias of a restricted field', async () => {
    const out = await runReportForTenant(rep, { report_type: 'deals', filters: [{ column: 'amount', op: 'gt', value: 50000 }] });
    expect(out).toMatchObject({ status: 400 });
  });

  it('drops the amount total from a pipeline aggregate, and scopes and de-archives it', async () => {
    const out = await runReportForTenant(rep, { report_type: 'pipeline' });
    expect('rows' in out).toBe(true);
    expect(Object.keys(h.selections[0] as object)).toEqual(['stage', 'count']);
    const q = render(h.wheres[0]);
    expect(q.sql).toMatch(OWNER('deals'));
    expect(q.sql).toContain("'archived'");
  });

  it('refuses a pipeline whose group-by field is restricted', async () => {
    h.restrictions = { deals: { stage_id: 'none' } };
    const out = await runReportForTenant(rep, { report_type: 'pipeline' });
    expect(out).toMatchObject({ status: 400 });
  });
});

describe('GET /reports (finder2 #3)', () => {
  const get = (type: string) => reportsRoute.GET(new NextRequest(`http://localhost/api/tenant/reports?type=${type}`), undefined as never);

  it('scopes contacts and strips restricted fields', async () => {
    h.rows = [{ id: 'c1', first_name: 'A', email: 'a@x.com' }];
    const res = await get('contacts');
    expect((await res.json()).data).toEqual([{ id: 'c1', first_name: 'A' }]);
    expect(render(h.wheres[0]).sql).toMatch(OWNER('contacts'));
  });

  it('strips deal amount, including under its `value` alias', async () => {
    h.rows = [{ id: 'd1', title: 'Big', value: '90000' }];
    const res = await get('deals');
    expect((await res.json()).data).toEqual([{ id: 'd1', title: 'Big' }]);
    expect(render(h.wheres[0]).sql).toMatch(OWNER('deals'));
  });

  it('scopes activities through their parent record or the actor', async () => {
    await get('activities');
    const q = render(h.wheres[0]);
    expect(q.sql).toContain('"activities"."user_id" = $');
    expect(q.sql).toMatch(/"activities"\."entity_id" in \(select "contacts"\."id" from "contacts"/);
    expect(q.sql).toContain('"activities"."deleted_at" is null');
  });

  it('summary leaves out the deal total when amount is restricted', async () => {
    h.rows = [{ count: 3, totalValue: '1000' }];
    const res = await get('summary');
    const [summary] = (await res.json()).data;
    expect(summary).not.toHaveProperty('deal_value');
    expect(summary).toHaveProperty('deals', 3);
  });
});

describe('POST /reports/builder (finder2 #3)', () => {
  const post = (body: unknown) => builderRoute.POST(new NextRequest('http://localhost/api/tenant/reports/builder', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }), undefined as never);

  it('refuses a sum over a restricted metric field', async () => {
    const res = await post({ entity: 'deals', metric: 'sum', metricField: 'amount', groupBy: 'stage' });
    expect(res.status).toBe(400);
    expect(h.executed).toHaveLength(0);
  });

  it('refuses a group-by on a restricted field', async () => {
    h.restrictions = { contacts: { lead_source: 'none' } };
    const res = await post({ entity: 'contacts', metric: 'count', groupBy: 'lead_source' });
    expect(res.status).toBe(400);
  });

  it('refuses a filter on a restricted field', async () => {
    h.restrictions = { contacts: { lead_source: 'none' } };
    const res = await post({ entity: 'contacts', metric: 'count', groupBy: 'lead_status', filters: { lead_source: 'web' } });
    expect(res.status).toBe(400);
  });

  it('counts only the rep\'s own rows', async () => {
    const res = await post({ entity: 'contacts', metric: 'count', groupBy: 'lead_status' });
    expect(res.status).toBe(200);
    const q = render(h.executed[0]);
    expect(q.sql).toMatch(OWNER('contacts'));
    expect(q.params).toContain(ME);
  });
});
