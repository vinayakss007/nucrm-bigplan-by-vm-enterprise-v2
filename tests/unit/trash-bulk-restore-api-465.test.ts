/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #465 — bulk restore from trash.
 *
 * `PATCH /api/tenant/trash` restored exactly one `{ id, resource_type }` row, so
 * the trash page had no way to bring back a selection. The bulk shape
 * `{ items: [...] }` reuses the single-row sequence per item (permission of the
 * row's own type, owner scope, RLS-armed transaction, concurrency stamp, plan
 * counter) and answers per item instead of failing the whole batch on the first
 * bad row.
 *
 * The fake database below answers a rendered predicate the way Postgres would:
 * it finds the row whose id the query binds, checks the tenant it states, and
 * applies the owner clause when the query carries one. A route that skipped the
 * owner predicate would restore a foreign row and fail the scope case.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { getTableName } from 'drizzle-orm';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const MINE = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

const CONTACT_MINE = '44444444-4444-4444-8444-444444444444';
const CONTACT_OTHER = '55555555-5555-4555-8555-555555555555';
const DEAL_MINE = '66666666-6666-4666-8666-666666666666';
const MISSING = '77777777-7777-4777-8777-777777777777';

const dialect = new PgDialect({} as never);
const OWNER_CLAUSE = /\("(contacts|deals)"\."assigned_to" = .* OR "\1"\."created_by" = /i;

type Fixture = {
  id: string; table: string; assignedTo: string | null; createdBy: string | null;
  deletedAt: Date; updatedAt: Date;
};

type Captured = { sql: string; params: unknown[]; table: string };

let reads: Captured[] = [];
let updates: Captured[] = [];
let audits: unknown[] = [];
let rows: Record<string, Fixture> = {};
/** Force the guarded UPDATE to match nothing, to exercise the stale outcome. */
let stale = false;

function render(predicate: unknown) {
  const q = dialect.sqlToQuery(predicate as never);
  return { sql: q.sql, params: q.params as unknown[] };
}

function narrowed(query: Captured) {
  return OWNER_CLAUSE.test(query.sql) && query.params.filter((p) => p === MINE).length >= 2;
}

/**
 * Postgres semantics for this route's statements: a query that binds an id
 * addresses that row (none when it does not exist), a query that does not is a
 * scan of the relation. The tenant and owner predicates narrow what matches.
 */
function matching(query: Captured | undefined) {
  if (!query) return [];
  const bindsId = query.sql.includes(`"${query.table}"."id" =`);
  const id = bindsId ? String(query.params[0]) : undefined;
  const candidates = bindsId
    ? (rows[id!] && rows[id!].table === query.table ? [rows[id!]] : [])
    : Object.values(rows).filter((r) => r.table === query.table);
  if (candidates.length === 0) return [];
  if (query.sql.includes(`"${query.table}"."tenant_id"`) && !query.params.includes(TENANT)) return [];
  if (!narrowed(query)) return candidates;
  return candidates.filter((r) => r.assignedTo === MINE || r.createdBy === MINE);
}

function makeSelectBuilder() {
  const builder: Record<string, unknown> = {};
  let table = '';
  let where: Captured | undefined;
  builder['from'] = (relation: object) => {
    table = getTableName(relation as never);
    return builder;
  };
  builder['where'] = (predicate: unknown) => {
    where = { ...render(predicate), table };
    reads.push(where);
    return builder;
  };
  builder['limit'] = () =>
    Promise.resolve(matching(where).map((r) => ({ id: r.id, updatedAt: r.updatedAt })));
  builder['then'] = (done: (v: unknown) => unknown) =>
    Promise.resolve(matching(where).map((r) => ({ id: r.id, updatedAt: r.updatedAt }))).then(done);
  return builder;
}

function makeWriter(table: string) {
  const writer: Record<string, unknown> = {};
  writer['set'] = () => writer;
  writer['where'] = (predicate: unknown) => {
    const q = { ...render(predicate), table };
    updates.push(q);
    const hit = matching(q);
    const affected = hit.length && !stale ? hit.map((r) => ({ id: r.id })) : [];
    return Object.assign(Promise.resolve(Object.assign(affected, { rowCount: affected.length })), {
      returning: () => Promise.resolve(affected),
    });
  };
  return writer;
}

const mockDb: Record<string, unknown> = {
  select: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  insert: vi.fn(),
  transaction: vi.fn(),
  execute: vi.fn(),
};

vi.mock('@/drizzle/db', () => ({ db: mockDb }));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn().mockResolvedValue(undefined), tenantMeta: () => ({}) }));
vi.mock('@/lib/audit', () => ({
  logAudit: (entry: unknown) => { audits.push(entry); return Promise.resolve(); },
}));
vi.mock('@/lib/api/validate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/validate')>();
  return { ...actual, readJsonBody: async () => body };
});

const { requireAuth } = await import('@/lib/auth/middleware');
const trashRoute = await import('@/app/api/tenant/trash/route');

let body: Record<string, unknown> = {};

function ctxWith(permissions: Record<string, boolean>, isAdmin = false): AuthContext {
  return {
    userId: MINE, tenantId: TENANT, roleSlug: 'rep', permissions,
    isAdmin, isSuperAdmin: false,
  } as unknown as AuthContext;
}

// A rep who may edit contacts and deals but sees only their own rows.
const REP = {
  'contacts.edit': true, 'contacts.view_all': false,
  'deals.edit': true, 'deals.view_all': false,
};
const CONTACTS_ONLY = { 'contacts.edit': true };

async function patch(perms: Record<string, boolean>, payload: Record<string, unknown>) {
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue(ctxWith(perms));
  body = payload;
  const req = new NextRequest(new URL('http://localhost:3000/api/tenant/trash'), {
    method: 'PATCH',
    headers: { 'x-forwarded-for': '127.0.0.1', 'content-type': 'application/json' },
  });
  return (trashRoute.PATCH as (req: NextRequest) => Promise<Response>)(req);
}

const fix = (id: string, table: string, assignedTo: string | null, createdBy: string | null): Fixture => ({
  id, table, assignedTo, createdBy,
  deletedAt: new Date('2026-10-01T10:00:00Z'),
  updatedAt: new Date('2026-10-02T10:00:00.500Z'),
});

beforeEach(() => {
  reads = [];
  updates = [];
  audits = [];
  stale = false;
  body = {};
  mockDb.select.mockImplementation(() => makeSelectBuilder());
  mockDb.update.mockImplementation((t: object) => makeWriter(getTableName(t as never)));
  mockDb.delete.mockImplementation((t: object) => makeWriter(getTableName(t as never)));
  mockDb.transaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(mockDb));
  mockDb.execute.mockResolvedValue({ rows: [] });
  rows = {
    [CONTACT_MINE]: fix(CONTACT_MINE, 'contacts', MINE, OTHER),
    [CONTACT_OTHER]: fix(CONTACT_OTHER, 'contacts', OTHER, OTHER),
    [DEAL_MINE]: fix(DEAL_MINE, 'deals', MINE, MINE),
  };
});

describe('bulk restore from trash (#465)', () => {
  it('restores every item, one tenant-armed transaction per item', async () => {
    const res = await patch(REP, {
      items: [
        { id: CONTACT_MINE, resource_type: 'contact' },
        { id: DEAL_MINE, resource_type: 'deal' },
      ],
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.summary).toEqual({ total: 2, restored: 2, denied: 0, notFound: 0, failed: 0 });
    expect(json.results.map((r: { status: string }) => r.status)).toEqual(['restored', 'restored']);
    expect(mockDb.transaction).toHaveBeenCalledTimes(2);
    // One counter bump per restored contact/deal, never more.
    const bumps = updates.filter((u) => u.table === 'tenants');
    expect(bumps).toHaveLength(2);
    expect(bumps.every((b) => b.params.includes(TENANT))).toBe(true);
    // One summary audit row, not one per item.
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'bulk_restore', entityType: 'trash' });
  });

  it('keeps a mixed selection partial: allowed rows restore, others are denied', async () => {
    const res = await patch(CONTACTS_ONLY, {
      items: [
        { id: CONTACT_MINE, resource_type: 'contact' },
        { id: DEAL_MINE, resource_type: 'deal' },
      ],
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.summary).toEqual({ total: 2, restored: 1, denied: 1, notFound: 0, failed: 0 });
    expect(json.results[0].status).toBe('restored');
    expect(json.results[1]).toMatchObject({ status: 'denied', resource_type: 'deal' });
    expect(json.results[1].error).toContain('deals.edit');
    // The denied row never opened a transaction or bumped a counter.
    expect(mockDb.transaction).toHaveBeenCalledTimes(1);
    expect(updates.filter((u) => u.table === 'tenants')).toHaveLength(1);
  });

  it('reports a row that is not in the trash as not-found instead of failing the batch', async () => {
    const res = await patch(REP, {
      items: [
        { id: CONTACT_MINE, resource_type: 'contact' },
        { id: MISSING, resource_type: 'contact' },
      ],
    });
    const json = await res.json();
    expect(json.summary).toEqual({ total: 2, restored: 1, denied: 0, notFound: 1, failed: 0 });
    expect(json.results.map((r: { status: string }) => r.status)).toEqual(['restored', 'not-found']);
  });

  it('reports a stale guarded write as failed and leaves its counter alone', async () => {
    stale = true;
    const res = await patch(REP, { items: [{ id: CONTACT_MINE, resource_type: 'contact' }] });
    const json = await res.json();
    expect(json.results[0].status).toBe('failed');
    expect(json.results[0].error).toContain('Stale data');
    expect(updates.filter((u) => u.table === 'tenants')).toHaveLength(0);
  });

  it('does not restore a foreign row a rep cannot see', async () => {
    const res = await patch(REP, { items: [{ id: CONTACT_OTHER, resource_type: 'contact' }] });
    const json = await res.json();
    expect(json.results[0].status).toBe('not-found');
    // The pre-read carried the owner clause, and no write followed it.
    expect(reads[0].sql).toMatch(OWNER_CLAUSE);
    expect(updates.filter((u) => u.table === 'contacts')).toHaveLength(0);
  });

  it('caps one request at MAX_BULK_RESTORE', async () => {
    const items = Array.from({ length: 501 }, () => ({ id: CONTACT_MINE, resource_type: 'contact' }));
    const res = await patch(REP, { items });
    expect(res.status).toBe(413);
    expect(mockDb.transaction).not.toHaveBeenCalled();
  });

  it('rejects an empty list', async () => {
    const res = await patch(REP, { items: [] });
    expect(res.status).toBe(400);
    expect(mockDb.transaction).not.toHaveBeenCalled();
  });

  it('rejects an item without a string id or resource_type', async () => {
    const res = await patch(REP, { items: [{ resource_type: 'contact' }] });
    expect(res.status).toBe(400);
    expect(mockDb.transaction).not.toHaveBeenCalled();
  });

  it('keeps the single-item shape working', async () => {
    const res = await patch(REP, { id: CONTACT_MINE, resource_type: 'contact' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, message: 'contact restored successfully' });
    expect(mockDb.transaction).toHaveBeenCalledTimes(1);
  });

  it('keeps the single-item 404 for a row outside the caller scope', async () => {
    const res = await patch(REP, { id: CONTACT_OTHER, resource_type: 'contact' });
    expect(res.status).toBe(404);
  });
});
