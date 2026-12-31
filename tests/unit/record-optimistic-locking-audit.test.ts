/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * H3 audit (database.md): lost updates on contacts, deals, companies and leads.
 *
 * The PATCH routes compared the UPDATE against the `updated_at` they had just
 * read themselves, so a form loaded minutes earlier silently overwrote a
 * colleague's save. They now take the client's `expectedUpdatedAt`, refuse a
 * stale one with 409 + the current record, and put it in the UPDATE's WHERE so
 * a write landing between the route's read and its UPDATE also loses.
 *
 * The db mock answers like Postgres: an UPDATE whose WHERE carries an
 * `updated_at` comparison only matches when that timestamp equals the row's
 * current one, and every matched UPDATE is recorded as a write.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RECORD = '33333333-3333-4333-8333-333333333333';
const T0 = new Date('2026-01-01T10:00:00.123Z');
const T1 = new Date('2026-01-01T10:05:00.456Z');
const dialect = new PgDialect({} as never);

// The row as the database holds it. `updatedAtSeenByUpdate` lets a test move
// the row on between the route's read and its UPDATE (a concurrent writer).
let row: Record<string, unknown> | null;
let updatedAtSeenByUpdate: Date | null;
let writes: { sql: string; params: unknown[] }[];
let lastSet: Record<string, unknown> = {};

function selectBuilder() {
  const b: Record<string, unknown> = {};
  for (const m of ['from', 'leftJoin', 'innerJoin', 'where', 'orderBy', 'groupBy']) b[m] = () => b;
  const rows = () => (row ? [{ ...row }] : []);
  b['limit'] = () => Promise.resolve(rows());
  b['then'] = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(rows()).then(resolve, reject);
  return b;
}

function updateBuilder() {
  let values: Record<string, unknown> = {};
  const b: Record<string, unknown> = {};
  b['set'] = (v: Record<string, unknown>) => { values = v; lastSet = v; return b; };
  b['where'] = (predicate: unknown) => {
    const q = dialect.sqlToQuery(predicate as never);
    const run = () => {
      if (!row) return [];
      const dbUpdatedAt = (updatedAtSeenByUpdate ?? row['updatedAt']) as Date;
      if (q.sql.includes('date_trunc')) {
        const stamps = q.params.filter((p): p is Date | string =>
          p instanceof Date || (typeof p === 'string' && !Number.isNaN(Date.parse(p)) && p.includes('T')));
        if (!stamps.some((p) => new Date(p).getTime() === dbUpdatedAt.getTime())) return [];
      }
      writes.push({ sql: q.sql, params: q.params });
      // an SQL expression (e.g. a jsonb merge) is computed by Postgres, not copied into the row
      row = { ...row, ...Object.fromEntries(Object.entries(values).filter(([, v]) => !(v && typeof v === 'object' && 'queryChunks' in v))) };
      return [{ ...row }];
    };
    return {
      returning: () => Promise.resolve(run()),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(run()).then(resolve, reject),
    };
  };
  return b;
}

const mockDb = {
  execute: vi.fn(() => Promise.resolve()),
  select: vi.fn(() => selectBuilder()),
  update: vi.fn(() => updateBuilder()),
  insert: vi.fn(() => ({
    values: (v: Record<string, unknown>) => {
      const done = Promise.resolve([{ id: 'note-1', ...v }]);
      return { returning: () => done, then: done.then.bind(done) };
    },
  })),
  transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(mockDb)),
  query: {},
};

vi.mock('@/drizzle/db', () => ({ db: mockDb }));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(), tenantMeta: () => ({}) }));
vi.mock('@/lib/audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit')>()),
  logAudit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/webhooks', () => ({ fireWebhooks: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldRead: async (_ctx: unknown, _entity: string, rows: unknown[]) => rows,
  enforceFieldWrite: async (_ctx: unknown, _entity: string, body: unknown) => ({ body, stripped: [] }),
  attachStrippedFields: (res: Response) => res,
}));
vi.mock('@/lib/rbac/approval-producer', () => ({
  stageContactPatchResponse: async () => null,
  stageDealPatchResponse: async () => null,
  stageLeadPatchResponse: async () => null,
  stageCompanyPatchResponse: async () => null,
  loadBaseUpdatedAt: async () => (row ? row['updatedAt'] : null),
}));
vi.mock('@/lib/formula/sync', () => ({ syncCalculatedFields: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/history', () => ({ trackFieldChange: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/dashboard/widget-cache', () => ({ invalidateWidgetCache: vi.fn() }));
vi.mock('@/lib/cache', () => ({ cache: { delByPattern: vi.fn().mockResolvedValue(undefined) } }));
const mockCreateNotification = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/lib/notifications', () => ({
  createNotification: mockCreateNotification,
  notifyTenantMembers: vi.fn().mockResolvedValue(undefined),
  processMentions: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/automation/schedule', () => ({ scheduleAutomations: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/automation/deal-events', () => ({ scheduleDealLostAutomation: vi.fn() }));
vi.mock('@/lib/cron/sequence-steps', () => ({ cancelOpenEnrollments: vi.fn() }));

const { requireAuth } = await import('@/lib/auth/middleware');

const ENTITIES = [
  {
    name: 'contacts',
    route: () => import('@/app/api/tenant/contacts/[id]/route'),
    perms: { 'contacts.view': true, 'contacts.edit': true, 'contacts.view_all': true },
    body: { first_name: 'Edited' },
    row: { firstName: 'Ann', lastName: 'Lee' },
  },
  {
    name: 'deals',
    route: () => import('@/app/api/tenant/deals/[id]/route'),
    perms: { 'deals.view': true, 'deals.edit': true, 'deals.view_all': true },
    body: { title: 'Edited' },
    row: { title: 'Big deal', stageId: null, contactId: null, amount: '10' },
  },
  {
    name: 'companies',
    route: () => import('@/app/api/tenant/companies/[id]/route'),
    perms: { 'companies.view': true, 'companies.edit': true, 'companies.view_all': true },
    body: { name: 'Edited' },
    row: { name: 'Acme' },
  },
  {
    name: 'leads',
    route: () => import('@/app/api/tenant/leads/[id]/route'),
    perms: { 'leads.view': true, 'leads.edit': true, 'leads.view_all': true },
    body: { first_name: 'Edited' },
    row: { firstName: 'Bo', lastName: 'Ray' },
  },
] as const;

function ctxWith(permissions: Record<string, boolean>): AuthContext {
  return {
    userId: USER, tenantId: TENANT, roleSlug: 'manager', permissions,
    isAdmin: false, isSuperAdmin: false,
  } as unknown as AuthContext;
}

async function patch(entity: (typeof ENTITIES)[number], body: Record<string, unknown>) {
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue(ctxWith(entity.perms));
  const req = new NextRequest(new URL(`http://localhost:3000/api/tenant/${entity.name}/${RECORD}`), {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
    body: JSON.stringify(body),
  });
  const mod = await entity.route();
  const handler = mod.PATCH as unknown as (r: NextRequest, o: unknown) => Promise<Response>;
  return handler(req, { params: Promise.resolve({ id: RECORD }) });
}

beforeEach(() => {
  writes = [];
  updatedAtSeenByUpdate = null;
  mockDb.select.mockImplementation(() => selectBuilder());
  mockDb.update.mockImplementation(() => updateBuilder());
});

describe.each(ENTITIES)('PATCH /api/tenant/$name/[id] optimistic locking (H3 audit)', (entity) => {
  beforeEach(() => {
    row = {
      id: RECORD, tenantId: TENANT, assignedTo: USER, createdBy: USER,
      deletedAt: null, updatedAt: T0, ...entity.row,
    };
  });

  it('refuses a stale expectedUpdatedAt with 409 and the current record, and writes nothing', async () => {
    const before = { ...row };
    const res = await patch(entity, { ...entity.body, expectedUpdatedAt: new Date(T0.getTime() - 60_000).toISOString() });

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe('CONCURRENCY_CONFLICT');
    expect(json.error.message).toMatch(/changed by someone else/);
    expect(json.error.details.current.id).toBe(RECORD);
    expect(json.error.details.current).not.toHaveProperty('tenantId');
    expect(writes).toHaveLength(0);
    expect(row).toEqual(before);
  });

  it('applies the edit when expectedUpdatedAt matches, guarding the UPDATE with it', async () => {
    const res = await patch(entity, { ...entity.body, expectedUpdatedAt: T0.toISOString() });

    expect(res.status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.sql).toContain('date_trunc');
    expect(writes[0]!.params.some((p) => p instanceof Date && p.getTime() === T0.getTime())).toBe(true);
  });

  it('loses atomically when another write lands between the read and the UPDATE', async () => {
    // The route's read still sees T0, but the row has moved on to T1 by the time
    // the UPDATE runs: the WHERE predicate must match zero rows.
    updatedAtSeenByUpdate = T1;
    const res = await patch(entity, { ...entity.body, expectedUpdatedAt: T0.toISOString() });

    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('CONCURRENCY_CONFLICT');
    expect(writes).toHaveLength(0);
  });

  it('rejects an unparseable expectedUpdatedAt with 400 instead of skipping the check', async () => {
    const res = await patch(entity, { ...entity.body, expectedUpdatedAt: 'not-a-date' });
    expect(res.status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it('keeps the old behaviour when no precondition is sent', async () => {
    const res = await patch(entity, { ...entity.body });
    expect(res.status).toBe(200);
    expect(writes).toHaveLength(1);
  });
});

describe('client: fetchJsonOrThrow / expectedVersion (H3 audit)', () => {
  it('throws RecordConflictError carrying the current record on a CONCURRENCY_CONFLICT 409', async () => {
    const { fetchJsonOrThrow, RecordConflictError } = await import('@/lib/fetch-json');
    const body = { ok: false, error: { code: 'CONCURRENCY_CONFLICT', message: 'This record was changed by someone else.', details: { current: { id: RECORD } } } };
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status: 409 }));
    try {
      const err = await fetchJsonOrThrow('/api/tenant/contacts/x', { method: 'PATCH' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(RecordConflictError);
      expect((err as InstanceType<typeof RecordConflictError>).current).toEqual({ id: RECORD });
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps other 409s (e.g. duplicate email) as plain errors', async () => {
    const { fetchJsonOrThrow, RecordConflictError } = await import('@/lib/fetch-json');
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Another contact with this email already exists' }), { status: 409 }));
    try {
      const err = await fetchJsonOrThrow('/api/tenant/contacts/x', { method: 'PATCH' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(RecordConflictError);
    } finally {
      spy.mockRestore();
    }
  });

  it('expectedVersion sends the loaded updated_at as an ISO string, or nothing', async () => {
    const { expectedVersion } = await import('@/lib/fetch-json');
    expect(expectedVersion(T0)).toEqual({ expectedUpdatedAt: T0.toISOString() });
    expect(expectedVersion(T0.toISOString())).toEqual({ expectedUpdatedAt: T0.toISOString() });
    expect(expectedVersion(null)).toEqual({});
    expect(expectedVersion('garbage')).toEqual({});
  });
});

describe('POST /api/tenant/contacts/[id]/notes hands back the version it bumped (H3 audit)', () => {
  beforeEach(() => {
    row = { id: RECORD, tenantId: TENANT, assignedTo: USER, createdBy: USER, deletedAt: null, updatedAt: T0 };
  });

  async function postNote(body: Record<string, unknown>) {
    (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue(
      ctxWith({ 'contacts.view': true, 'contacts.edit': true, 'contacts.view_all': true }));
    const req = new NextRequest(new URL(`http://localhost:3000/api/tenant/contacts/${RECORD}/notes`), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
      body: JSON.stringify(body),
    });
    const mod = await import('@/app/api/tenant/contacts/[id]/notes/route');
    const handler = mod.POST as unknown as (r: NextRequest, o: unknown) => Promise<Response>;
    return handler(req, { params: Promise.resolve({ id: RECORD }) });
  }

  it('returns contact_updated_at when the caller\'s version was still current', async () => {
    const res = await postNote({ type: 'note', content: 'hi', expectedUpdatedAt: T0.toISOString() });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.contact_updated_at).toBeTruthy();
    expect(new Date(json.contact_updated_at).getTime()).not.toBe(T0.getTime());
  });

  it('still saves the note but returns no version when the contact moved on', async () => {
    const res = await postNote({ type: 'note', content: 'hi', expectedUpdatedAt: new Date(T0.getTime() - 1000).toISOString() });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data.id).toBe('note-1');
    expect(json).not.toHaveProperty('contact_updated_at');
    expect(writes).toHaveLength(1); // the unconditional touch
  });
});

// Live multi-user sim 2026-12-31: a rep handed a deal to a colleague and the
// colleague was never told. Create sent deal_assigned; reassignment did not.
describe('PATCH /api/tenant/deals/[id] reassignment notifies the new owner', () => {
  const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const deal = ENTITIES.find((e) => e.name === 'deals')!;
  beforeEach(() => {
    mockCreateNotification.mockClear();
    row = { id: RECORD, tenantId: TENANT, assignedTo: USER, createdBy: USER, deletedAt: null, updatedAt: T0, ...deal.row };
  });

  it('sends deal_assigned to the colleague the deal moved to', async () => {
    const res = await patch(deal, { assigned_to: OTHER });
    expect(res.status).toBe(200);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    expect(mockCreateNotification).toHaveBeenCalledWith(expect.objectContaining({
      userId: OTHER, tenantId: TENANT, type: 'deal_assigned', entity_id: RECORD,
    }));
  });

  it('stays quiet when the owner does not change or the caller takes it themselves', async () => {
    expect((await patch(deal, { title: 'Renamed' })).status).toBe(200);
    expect((await patch(deal, { assigned_to: USER })).status).toBe(200);
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });
});

// Live sim 2026-12-31: industry template deal fields (listing_url, premium_amount,
// ...) sent on the deal API were dropped; contacts/leads/companies kept theirs.
describe('PATCH /api/tenant/deals/[id] custom_fields', () => {
  const deal = ENTITIES.find((e) => e.name === 'deals')!;
  beforeEach(() => {
    lastSet = {};
    row = { id: RECORD, tenantId: TENANT, assignedTo: USER, createdBy: USER, deletedAt: null, updatedAt: T0, ...deal.row };
  });

  it('merges the given keys into custom_fields instead of dropping them', async () => {
    const res = await patch(deal, { custom_fields: { listing_url: 'https://x.example' } });
    expect(res.status).toBe(200);
    const q = dialect.sqlToQuery(lastSet['customFields'] as never);
    expect(q.sql).toMatch(/COALESCE\("deals"\."custom_fields", '\{\}'::jsonb\) \|\| \$\d+::jsonb/);
    expect(q.params).toContain(JSON.stringify({ listing_url: 'https://x.example' }));
  });

  it('leaves custom_fields alone when the body does not carry them', async () => {
    await patch(deal, { title: 'Renamed' });
    expect(lastSet).not.toHaveProperty('customFields');
  });
});
