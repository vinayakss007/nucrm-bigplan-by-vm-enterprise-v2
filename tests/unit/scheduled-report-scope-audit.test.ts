/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Finder2 #1 — scheduled reports emailed a whole-entity export to any address.
 *
 * `POST /api/tenant/reports/scheduled` checked only `reports.create` and stored
 * the recipients unvalidated, and the cron exported with no owner scope and no
 * field projection. These tests pin the create/edit half (export permission,
 * members-only recipients, a cap) and the real access helpers the cron uses
 * (owner scope by the creator's view_all, field projection by their role,
 * creator context from an active membership only). The cron half is in
 * scheduled-report-delivery.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ME = '22222222-2222-4222-8222-222222222222';
const REPORT_ID = '33333333-3333-4333-8333-333333333333';

let body: Record<string, unknown> = {};
let inserted: Record<string, unknown>[] = [];
let updated: Record<string, unknown>[] = [];
let existingType: string | null = 'contacts';
let memberRows: Array<Record<string, unknown>> = [];

const mockDb = {
  insert: vi.fn(() => ({
    values: (v: Record<string, unknown>) => {
      inserted.push(v);
      return { returning: async () => [{ id: REPORT_ID, ...v }] };
    },
  })),
  select: vi.fn(() => ({
    from: () => ({
      where: () => ({
        limit: async () => (existingType ? [{ type: existingType }] : []),
      }),
    }),
  })),
  update: vi.fn(() => ({
    set: (v: Record<string, unknown>) => {
      updated.push(v);
      return { where: async () => [] };
    },
  })),
};

// The tenant-bound client the access helpers read members through. Returns
// `memberRows` for both the member-email list and the creator lookup.
const tenantDb = {
  select: () => {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => Object.assign(Promise.resolve(memberRows), { limit: async () => memberRows }),
    };
    return chain;
  },
};

vi.mock('@/drizzle/db', () => ({ db: mockDb }));
vi.mock('@/lib/db', () => ({
  withTenantDb: async (_t: string, _u: string, fn: (db: unknown) => unknown) => fn(tenantDb),
}));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn().mockResolvedValue(undefined), tenantMeta: () => ({}) }));
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldRead: vi.fn(async (_ctx: unknown, _entity: string, rows: Record<string, unknown>[]) =>
    rows.map(({ email: _e, ...rest }) => rest)),
}));
vi.mock('@/lib/api/validate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/validate')>();
  return { ...actual, readJsonBody: async () => body };
});

const { requireAuth } = await import('@/lib/auth/middleware');
const route = await import('@/app/api/tenant/reports/scheduled/route');
const access = await import('@/lib/reports/scheduled-report-access');
const { partitionRecipients, MAX_SCHEDULED_REPORT_RECIPIENTS } = await import('@/lib/reports/scheduled-report-recipients');
const { enforceFieldRead } = await import('@/lib/rbac/enforce');

function ctxWith(permissions: Record<string, boolean>, roleSlug = 'rep'): AuthContext {
  return { userId: ME, tenantId: TENANT, roleSlug, permissions, isAdmin: false, isSuperAdmin: false };
}

const req = (method: string) => new NextRequest('http://localhost/api/tenant/reports/scheduled', { method });

const validReport = { name: 'Weekly', type: 'contacts', frequency: 'weekly', recipients: ['me@acme.com'] };

beforeEach(() => {
  body = {};
  inserted = [];
  updated = [];
  existingType = 'contacts';
  memberRows = [{ email: 'me@acme.com' }, { email: 'Boss@Acme.com' }];
  vi.mocked(requireAuth).mockResolvedValue(ctxWith({ 'reports.create': true, 'contacts.export': true }));
});

describe('POST /api/tenant/reports/scheduled (finder2 #1)', () => {
  it('refuses reports.create without the entity export permission', async () => {
    vi.mocked(requireAuth).mockResolvedValue(ctxWith({ 'reports.create': true }));
    body = { ...validReport };
    const res = await route.POST(req('POST'), undefined as never);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain('contacts.export');
    expect(inserted).toHaveLength(0);
  });

  it('a tasks schedule needs reports.export (there is no tasks.export)', async () => {
    body = { ...validReport, type: 'tasks' };
    const res = await route.POST(req('POST'), undefined as never);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain('reports.export');
  });

  it('rejects a recipient who is not an active member', async () => {
    body = { ...validReport, recipients: ['me@acme.com', 'me@gmail.com'] };
    const res = await route.POST(req('POST'), undefined as never);
    expect(res.status).toBe(400);
    expect((await res.json()).error.details).toEqual({ rejected_recipients: ['me@gmail.com'] });
    expect(inserted).toHaveLength(0);
  });

  it(`rejects more than ${MAX_SCHEDULED_REPORT_RECIPIENTS} recipients`, async () => {
    body = { ...validReport, recipients: Array.from({ length: 21 }, (_, i) => `u${i}@acme.com`) };
    const res = await route.POST(req('POST'), undefined as never);
    expect(res.status).toBe(400);
    expect(inserted).toHaveLength(0);
  });

  it('rejects a type the cron cannot deliver', async () => {
    body = { ...validReport, type: 'leads' };
    const res = await route.POST(req('POST'), undefined as never);
    expect(res.status).toBe(400);
  });

  it('creates a schedule for members (case-insensitive) when the caller can export', async () => {
    body = { ...validReport, recipients: ['me@acme.com', 'boss@acme.com'] };
    const res = await route.POST(req('POST'), undefined as never);
    expect(res.status).toBe(201);
    expect(inserted[0]).toMatchObject({ tenantId: TENANT, createdBy: ME, type: 'contacts', format: 'csv' });
  });
});

describe('PATCH /api/tenant/reports/scheduled (finder2 #1)', () => {
  it('refuses an edit without the export permission of the stored type', async () => {
    vi.mocked(requireAuth).mockResolvedValue(ctxWith({ 'reports.create': true, 'contacts.export': true }));
    existingType = 'deals';
    body = { id: REPORT_ID, name: 'Renamed' };
    const res = await route.PATCH(req('PATCH'), undefined as never);
    expect(res.status).toBe(403);
    expect(updated).toHaveLength(0);
  });

  it('refuses to add an outside recipient', async () => {
    body = { id: REPORT_ID, recipients: ['me@gmail.com'] };
    const res = await route.PATCH(req('PATCH'), undefined as never);
    expect(res.status).toBe(400);
    expect(updated).toHaveLength(0);
  });

  it('applies an edit to member recipients', async () => {
    body = { id: REPORT_ID, recipients: ['boss@acme.com'] };
    const res = await route.PATCH(req('PATCH'), undefined as never);
    expect(res.status).toBe(200);
    expect(updated[0]).toMatchObject({ recipients: ['boss@acme.com'] });
  });
});

describe('scheduled-report access helpers (finder2 #1)', () => {
  const dialect = new PgDialect({} as never);

  it('scopes a creator without view_all to their own rows', () => {
    const { scope } = access.exportAccessFor(ctxWith({ 'contacts.export': true }), 'contacts');
    expect(scope).toBeDefined();
    const q = dialect.sqlToQuery(scope as never);
    expect(q.sql).toMatch(/"contacts"\."assigned_to" = \$1 or "contacts"\."created_by" = \$2/i);
    expect(q.params).toEqual([ME, ME]);
  });

  it('leaves a view_all creator unscoped, per entity', () => {
    expect(access.exportAccessFor(ctxWith({ 'deals.view_all': true }), 'deals').scope).toBeUndefined();
    expect(access.exportAccessFor(ctxWith({ 'deals.view_all': true }), 'contacts').scope).toBeDefined();
  });

  it('projects rows through the creator role field rules', async () => {
    const ctx = ctxWith({ 'contacts.export': true });
    const rows = await access.exportAccessFor(ctx, 'contacts').project([{ first_name: 'A', email: 'a@x.com' }]);
    expect(enforceFieldRead).toHaveBeenCalledWith(ctx, 'contacts', expect.any(Array));
    expect(rows).toEqual([{ first_name: 'A' }]);
  });

  it('builds the creator context from an active membership only', async () => {
    memberRows = [];
    expect(await access.loadMemberContext(TENANT, ME)).toBeNull();
    expect(await access.loadMemberContext(TENANT, null)).toBeNull();

    memberRows = [{ userId: ME, roleSlug: 'rep', permissions: { 'contacts.export': true }, email: 'me@acme.com', fullName: 'Me' }];
    const ctx = await access.loadMemberContext(TENANT, ME);
    expect(ctx).toMatchObject({ userId: ME, tenantId: TENANT, roleSlug: 'rep', isAdmin: false, isSuperAdmin: false });
    expect(access.canExportReportType(ctx!, 'contacts')).toBe(true);
    expect(access.canExportReportType(ctx!, 'deals')).toBe(false);
  });

  it('partitions recipients case-insensitively and de-duplicates', () => {
    const members = new Set(['me@acme.com']);
    expect(partitionRecipients(['ME@acme.com', 'me@acme.com', 'x@evil.com'], members))
      .toEqual({ allowed: ['me@acme.com'], rejected: ['x@evil.com'] });
  });
});
