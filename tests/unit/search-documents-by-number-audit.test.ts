/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Flow review finding 8: a customer calls about "INV-0042" or a ticket, and
 * GET /api/tenant/search had no branch for tickets, invoices or quotes.
 *
 * Asserted on the SQL drizzle renders, with `can()` left real. Each new branch
 * must run only with the `.view` permission (and module) its own list route
 * requires, skip silently otherwise, and carry the same scope as that list:
 * tenant + tombstone, no owner predicate (tickets/route.ts, invoices/route.ts
 * and quotes/route.ts have none).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { getTableName, type Table } from 'drizzle-orm';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const MINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TICKET_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const dialect = new PgDialect({} as never);

let wheres: { sql: string; params: unknown[] }[] = [];
let rowsByTable: Record<string, unknown[]> = {};
const mockDb = { select: vi.fn() };

function makeBuilder() {
  const builder: Record<string, unknown> = {};
  let table = '';
  const chain = () => builder;
  for (const m of ['leftJoin', 'innerJoin', 'orderBy', 'groupBy', 'limit']) builder[m] = chain;
  builder['from'] = (t: unknown) => {
    table = getTableName(t as Table);
    return builder;
  };
  builder['where'] = (predicate: unknown) => {
    const rendered = dialect.sqlToQuery(predicate as never);
    wheres.push({ sql: rendered.sql, params: rendered.params });
    return builder;
  };
  builder['then'] = (resolve: (v: unknown) => unknown) => {
    return resolve(rowsByTable[table] ?? []);
  };
  return builder;
}

vi.mock('@/drizzle/db', () => ({ db: mockDb }));
const moduleActive = vi.fn(async (_ctx: unknown, _id: string) => true);
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return {
    ...actual,
    requireAuth: vi.fn(),
    requireModule: vi.fn(async (ctx: unknown, id: string) =>
      (await moduleActive(ctx, id)) ? null : NextResponse.json({ error: `Module not active: ${id}` }, { status: 403 })),
  };
});
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(), tenantMeta: () => ({}) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => null }));
vi.mock('@/lib/rbac/enforce', () => ({ enforceFieldRead: async (_c: unknown, _e: string, rows: unknown[]) => rows }));
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));

const { requireAuth } = await import('@/lib/auth/middleware');
const searchRoute = await import('@/app/api/tenant/search/route');

function ctxWith(permissions: Record<string, boolean>): AuthContext {
  return {
    userId: MINE, tenantId: TENANT, roleSlug: 'rep', permissions,
    isAdmin: false, isSuperAdmin: false,
  } as unknown as AuthContext;
}

async function search(ctx: AuthContext, query: string) {
  wheres = [];
  mockDb.select.mockImplementation(() => makeBuilder());
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue(ctx);
  const res = await (searchRoute.GET as (req: NextRequest) => Promise<Response>)(
    new NextRequest(new URL(`/api/tenant/search?${query}`, 'http://localhost:3000'), {
      method: 'GET',
      headers: { 'x-forwarded-for': '127.0.0.1' },
    }),
  );
  return res;
}

const clausesOn = (table: string) => wheres.filter(w => w.sql.includes(`"${table}"."tenant_id"`));

const DOCS = { 'tickets.view': true, 'invoices.view': true, 'quotes.view': true };
const BRANCHES = [
  ['support_tickets', 'tickets', 'tickets.view', 'service-helpdesk'],
  ['invoices', 'invoices', 'invoices.view', null],
  ['quotes', 'quotes', 'quotes.view', 'sales-quotes'],
] as const;

beforeEach(() => {
  rowsByTable = {};
  moduleActive.mockReset();
  moduleActive.mockImplementation(async () => true);
});

describe('document branches run only with their list permission (finding 8)', () => {
  it.each(BRANCHES)('%s runs with %s', async (table, type) => {
    const res = await search(ctxWith(DOCS), `q=0042&type=${type}`);
    expect(res.status, await res.text()).toBe(200);
    expect(clausesOn(table)).toHaveLength(1);
    expect(wheres).toHaveLength(1);
  });

  it.each(BRANCHES)('%s is skipped, not a 403, without %s', async (table, type, perm) => {
    const perms: Record<string, boolean> = { ...DOCS };
    delete perms[perm];
    const res = await search(ctxWith(perms), `q=0042&type=${type}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(clausesOn(table)).toHaveLength(0);
    expect(body[type]).toEqual([]);
  });

  it('an unfiltered rep search without document permissions runs only the original five', async () => {
    const res = await search(ctxWith({ 'contacts.view': true }), 'q=acme');
    expect(res.status).toBe(200);
    expect(wheres).toHaveLength(5);
    const body = await res.json();
    expect(body).toMatchObject({ tickets: [], invoices: [], quotes: [] });
  });

  it('an unfiltered search with all three permissions runs all eight branches', async () => {
    const res = await search(ctxWith(DOCS), 'q=acme');
    expect(res.status).toBe(200);
    expect(wheres).toHaveLength(8);
    for (const [table] of BRANCHES) expect(clausesOn(table), table).toHaveLength(1);
  });

  it.each(BRANCHES.filter(b => b[3] !== null))('%s is skipped when its module is off', async (table, type, _p, moduleId) => {
    moduleActive.mockImplementation(async (_c, id) => id !== moduleId);
    const res = await search(ctxWith(DOCS), `q=0042&type=${type}`);
    expect(res.status).toBe(200);
    expect(clausesOn(table)).toHaveLength(0);
    expect(moduleActive).toHaveBeenCalledWith(expect.anything(), moduleId);
  });

  it('the module is not even looked up when the permission is missing', async () => {
    await search(ctxWith({}), 'q=0042');
    expect(moduleActive).not.toHaveBeenCalled();
  });
});

describe('document branches are scoped like their list routes (finding 8)', () => {
  it.each(BRANCHES)('%s is tenant- and tombstone-scoped with no owner predicate', async (table, type) => {
    await search(ctxWith(DOCS), `q=0042&type=${type}`);
    const clause = clausesOn(table)[0]!;
    expect(clause.params).toContain(TENANT);
    expect(clause.sql).toContain(`"${table}"."deleted_at" is null`);
    // The list routes have no owner scope, so neither does search.
    expect(clause.sql).not.toMatch(/assigned_to|created_by/);
    expect(clause.params).not.toContain(MINE);
  });
});

describe('document branches match by number (finding 8)', () => {
  it('invoices match invoice_number or title with an escaped ILIKE pattern', async () => {
    await search(ctxWith(DOCS), 'q=INV-0042&type=invoices');
    const clause = clausesOn('invoices')[0]!;
    expect(clause.sql).toMatch(/"invoices"."invoice_number" ilike \$\d+/);
    expect(clause.sql).toMatch(/"invoices"."title" ilike \$\d+/);
    expect(clause.params).toContain('%INV-0042%');
  });

  it('quotes match quote_number or title', async () => {
    await search(ctxWith(DOCS), 'q=QT-7&type=quotes');
    const clause = clausesOn('quotes')[0]!;
    expect(clause.sql).toMatch(/"quotes"."quote_number" ilike \$\d+/);
    expect(clause.sql).toMatch(/"quotes"."title" ilike \$\d+/);
    expect(clause.params).toContain('%QT-7%');
  });

  it('LIKE wildcards in the query are escaped, not interpreted', async () => {
    await search(ctxWith(DOCS), `q=${encodeURIComponent('50%_off')}&type=invoices`);
    expect(clausesOn('invoices')[0]!.params).toContain('%50\\%\\_off%');
  });

  it('tickets match the subject, and an exact ticket id when the query is a UUID', async () => {
    await search(ctxWith(DOCS), 'q=printer&type=tickets');
    let clause = clausesOn('support_tickets')[0]!;
    expect(clause.sql).toMatch(/"support_tickets"."subject" ilike \$\d+/);
    expect(clause.sql).not.toMatch(/"support_tickets"."id" = /);

    await search(ctxWith(DOCS), `q=${TICKET_ID}&type=tickets`);
    clause = clausesOn('support_tickets')[0]!;
    expect(clause.sql).toMatch(/"support_tickets"."id" = \$\d+/);
    expect(clause.params).toContain(TICKET_ID);
  });

  it('returns the rows under new keys and counts them in total, keeping the old keys', async () => {
    rowsByTable = {
      invoices: [{ id: 'i1', invoice_number: 'INV-0042', title: null, status: 'paid', first_name: 'Ada', last_name: 'L' }],
      quotes: [{ id: 'q1', quote_number: 'QT-0042', title: 'Renewal', status: 'sent', first_name: null, last_name: null }],
    };
    const res = await search(ctxWith(DOCS), 'q=0042');
    const body = await res.json();
    for (const key of ['contacts', 'leads', 'deals', 'companies', 'tasks', 'tickets']) expect(body[key], key).toEqual([]);
    expect(body.invoices).toHaveLength(1);
    expect(body.quotes).toHaveLength(1);
    expect(body.total).toBe(2);
  });

  it('an empty query returns the new keys empty and runs nothing', async () => {
    const res = await search(ctxWith(DOCS), 'q=');
    expect(await res.json()).toMatchObject({ tickets: [], invoices: [], quotes: [], total: 0 });
    expect(wheres).toHaveLength(0);
  });
});
