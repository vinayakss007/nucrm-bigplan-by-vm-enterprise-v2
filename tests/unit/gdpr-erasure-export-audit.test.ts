/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * GDPR erasure and export (finder3 #4).
 *
 * Before: the erasure UPDATEs for notes, activities and email_log named columns
 * that do not exist (notes/email_log `metadata`, activities `title`), every step
 * skipped trashed rows, contacts kept most PII columns, and the request was
 * logged "completed" anyway. Six of the eight export queries named missing
 * columns, so those categories always came back empty.
 *
 * These tests pin:
 *  - every table and column in EXPORT_PLAN and ERASURE_STEPS exists in drizzle/schema;
 *  - erasure statements cover trashed rows (no `deleted_at IS NULL` filter);
 *  - contacts erasure clears every PII column the schema has;
 *  - a failing step is reported and the other steps still run;
 *  - the route records an incomplete erasure or export as `failed`, never `completed`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { is } from 'drizzle-orm';
import { PgDialect, PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import * as schema from '@/drizzle/schema';

const H = vi.hoisted(() => ({
  execute: vi.fn(),
  insertReturning: vi.fn(),
  markRequestCompleted: vi.fn(async () => true),
  markRequestFailed: vi.fn(async () => true),
  logAudit: vi.fn(async () => undefined),
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    execute: H.execute,
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ ownerId: 'user-1' }] }) }) }),
    insert: () => ({ values: () => ({ returning: H.insertReturning }) }),
  },
}));
vi.mock('@/lib/db/request-connection', () => ({
  runParallelReads: async (thunks: Array<() => Promise<unknown>>) => Promise.all(thunks.map((t) => t())),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({
    userId: 'user-1', tenantId: 'tenant-1', isAdmin: true, isSuperAdmin: false,
    roleSlug: 'admin', permissions: {}, authMethod: 'jwt',
  })),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/modules/gate', () => ({ requireModule: vi.fn(async () => null) }));
vi.mock('@/lib/audit', () => ({ logAudit: H.logAudit }));
vi.mock('@/lib/compliance/erasure-guard', () => ({ checkErasureAllowed: () => ({ ok: true }) }));
vi.mock('@/lib/compliance/request-lifecycle', () => ({
  markRequestCompleted: H.markRequestCompleted,
  markRequestFailed: H.markRequestFailed,
  reapStaleProcessing: vi.fn(async ({ rows }: { rows: unknown[] }) => ({ rows })),
}));
vi.mock('@/lib/compliance/stale-requests', () => ({ reapStaleProcessingRequests: vi.fn(async () => undefined) }));

const dialect = new PgDialect();
const render = (q: unknown) => dialect.sqlToQuery(q as SQL);

function schemaColumns(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const cfg = getTableConfig(value);
    out.set(cfg.name, new Set(cfg.columns.map((c) => c.name)));
  }
  return out;
}

beforeEach(() => {
  H.execute.mockReset();
  H.execute.mockResolvedValue({ rows: [], rowCount: 1 });
  H.insertReturning.mockReset();
  H.insertReturning.mockResolvedValue([{ id: 'req-1' }]);
  H.markRequestCompleted.mockClear();
  H.markRequestFailed.mockClear();
  H.logAudit.mockClear();
});

describe('GDPR plans match drizzle/schema', () => {
  it('every export column exists', async () => {
    const { EXPORT_PLAN } = await import('@/lib/compliance/gdpr');
    const tables = schemaColumns();
    const missing: string[] = [];
    for (const [key, { table, columns }] of Object.entries(EXPORT_PLAN)) {
      const cols = tables.get(table);
      if (!cols) { missing.push(`${key}: table ${table}`); continue; }
      for (const c of columns) if (!cols.has(c)) missing.push(`${table}.${c}`);
    }
    expect(missing).toEqual([]);
    expect(Object.keys(EXPORT_PLAN).sort()).toEqual(
      ['activities', 'companies', 'contacts', 'deals', 'emails', 'files', 'notes', 'tasks'],
    );
  });

  it('every erasure column exists, and deleted_at exists where a step soft-deletes', async () => {
    const { ERASURE_STEPS } = await import('@/lib/compliance/gdpr');
    const tables = schemaColumns();
    const missing: string[] = [];
    for (const step of ERASURE_STEPS) {
      const cols = tables.get(step.table);
      if (!cols) { missing.push(`table ${step.table}`); continue; }
      if (!cols.has('tenant_id')) missing.push(`${step.table}.tenant_id`);
      if (step.softDelete !== cols.has('deleted_at')) missing.push(`${step.table}.deleted_at softDelete mismatch`);
      for (const c of Object.keys(step.set)) if (!cols.has(c)) missing.push(`${step.table}.${c}`);
    }
    expect(missing).toEqual([]);
  });

  it('contacts erasure clears every contact PII column in the schema', async () => {
    const { ERASURE_STEPS } = await import('@/lib/compliance/gdpr');
    const contacts = ERASURE_STEPS.find((s) => s.table === 'contacts')!;
    const pii = [
      'first_name', 'last_name', 'email', 'secondary_email', 'phone', 'mobile_phone', 'work_phone',
      'job_title', 'department', 'address', 'address_line1', 'address_line2', 'city', 'state', 'country',
      'postal_code', 'birthday', 'gender', 'avatar_url', 'linkedin_url', 'twitter_url', 'facebook_url',
      'instagram_url', 'website', 'owner_notes', 'notes', 'tags', 'custom_fields', 'metadata',
    ];
    expect(pii.filter((c) => !(c in contacts.set))).toEqual([]);
    const tables = ['contacts', 'contact_emails', 'companies', 'leads', 'notes', 'activities', 'email_log'];
    for (const t of tables) expect(ERASURE_STEPS.some((s) => s.table === t)).toBe(true);
  });
});

describe('anonymizeTenantData', () => {
  it('erases trashed rows too, scoped to the tenant', async () => {
    const { anonymizeTenantData, ERASURE_STEPS } = await import('@/lib/compliance/gdpr');
    await anonymizeTenantData('tenant-1');
    expect(H.execute).toHaveBeenCalledTimes(ERASURE_STEPS.length);
    for (const [q] of H.execute.mock.calls) {
      const { sql, params } = render(q);
      expect(sql).not.toMatch(/deleted_at IS NULL/i);
      expect(sql).toMatch(/WHERE tenant_id = \$1$/);
      expect(params).toEqual(['tenant-1']);
    }
    const notes = render(H.execute.mock.calls[ERASURE_STEPS.findIndex((s) => s.table === 'notes')]![0]).sql;
    expect(notes).toContain('deleted_at = COALESCE(deleted_at, NOW())');
    expect(notes).not.toContain('metadata');
  });

  it('reports a failing step and still runs the others', async () => {
    const { anonymizeTenantData, ERASURE_STEPS } = await import('@/lib/compliance/gdpr');
    H.execute.mockImplementation(async (q: unknown) => {
      if (render(q).sql.startsWith('UPDATE "notes"')) throw new Error('boom');
      return { rows: [], rowCount: 2 };
    });
    const result = await anonymizeTenantData('tenant-1');
    expect(result.failedSteps).toEqual(['notes']);
    expect(H.execute).toHaveBeenCalledTimes(ERASURE_STEPS.length);
    expect(result.anonymizedRecords).toBe(2 * (ERASURE_STEPS.length - 1));
    expect(result.categories['contacts']).toBe(2);
  });
});

describe('exportTenantData', () => {
  it('reads all 8 categories with trashed rows and reports none failed', async () => {
    const { exportTenantData } = await import('@/lib/compliance/gdpr');
    H.execute.mockResolvedValue({ rows: [{ id: 'x' }], rowCount: 1 });
    const result = await exportTenantData('tenant-1');
    expect(result.metadata.failedCategories).toEqual([]);
    expect(result.metadata.totalRecords).toBe(8);
    for (const [q] of H.execute.mock.calls) expect(render(q).sql).not.toMatch(/deleted_at IS NULL/i);
  });
});

describe('POST /api/tenant/compliance/gdpr', () => {
  const post = async (body: unknown) => {
    const { POST } = await import('@/app/api/tenant/compliance/gdpr/route');
    const req = new NextRequest('http://localhost/api/tenant/compliance/gdpr', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return (POST as unknown as (r: NextRequest) => Promise<Response>)(req);
  };

  it('records an erasure with a failed step as failed, naming the step', async () => {
    H.execute.mockImplementation(async (q: unknown) => {
      if (render(q).sql.startsWith('UPDATE "activities"')) throw new Error('boom');
      return { rows: [], rowCount: 1 };
    });
    const res = await post({ type: 'delete', confirm: 'DELETE' });
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.data).toMatchObject({ status: 'failed', failed: ['activities'] });
    expect(H.markRequestCompleted).not.toHaveBeenCalled();
    expect(H.markRequestFailed).toHaveBeenCalledWith('req-1', 'tenant-1', expect.stringContaining('activities'));
  });

  it('records a full erasure as completed', async () => {
    const res = await post({ type: 'delete', confirm: 'DELETE' });
    expect(res.status).toBe(201);
    expect(H.markRequestCompleted).toHaveBeenCalled();
    expect(H.markRequestFailed).not.toHaveBeenCalled();
  });

  it('records an export with a failed category as failed', async () => {
    H.execute.mockImplementation(async (q: unknown) => {
      if (render(q).sql.includes('FROM "deals"')) throw new Error('boom');
      return { rows: [], rowCount: 0 };
    });
    const res = await post({ type: 'export' });
    expect(res.status).toBe(500);
    expect(H.markRequestCompleted).not.toHaveBeenCalled();
    expect(H.markRequestFailed).toHaveBeenCalledWith('req-1', 'tenant-1', expect.stringContaining('deals'));
  });
});
