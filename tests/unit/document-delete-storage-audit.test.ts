/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Deleting a document deletes its stored object (finder2 #7).
 *
 * The Documents page deletes through `DELETE /api/tenant/documents?id=`, which
 * only tombstoned the row: the object stayed in the bucket while the storage
 * meter stopped counting it. Both delete routes now tombstone with
 * `metadata.storage_delete_pending`, delete the object after that write, clear
 * the flag on success, keep it (and the quota) on failure, and retry earlier
 * failures.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { getTableName } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dialect = new PgDialect({} as never);
const TENANT = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const OLD = '33333333-3333-4333-8333-333333333333';

const h = vi.hoisted(() => ({
  events: [] as string[],
  updates: [] as { table: string; set: Record<string, unknown>; sql: string; params: unknown[] }[],
  tombstoned: [] as unknown[],
  pending: [] as unknown[],
  failKeys: new Set<string>(),
}));

function render(p: unknown) {
  const q = dialect.sqlToQuery(p as never);
  return { sql: q.sql, params: q.params as unknown[] };
}

vi.mock('@/drizzle/db', () => {
  const db = {
    update: (t: object) => {
      let set: Record<string, unknown> = {};
      const b = {
        set: (s: Record<string, unknown>) => { set = s; return b; },
        where: (p: unknown) => {
          const q = render(p);
          const rendered: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(set)) rendered[k] = v instanceof Date ? v : JSON.stringify(render(v));
          h.updates.push({ table: getTableName(t as never), set: rendered, ...q });
          h.events.push(`update:${'deletedAt' in set ? 'tombstone' : 'clear'}`);
          return Object.assign(Promise.resolve([]), { returning: () => Promise.resolve(h.tombstoned) });
        },
      };
      return b;
    },
    select: () => {
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'where']) b[m] = () => b;
      b.limit = () => Promise.resolve(h.pending);
      return b;
    },
  };
  return { db };
});
vi.mock('@/lib/storage/s3', () => ({
  deleteObject: async (key: string, bucket?: string) => {
    h.events.push(`s3:${key}@${bucket}`);
    if (h.failKeys.has(key)) throw new Error('s3 down');
  },
  getSignedUrl: vi.fn(),
  getSignedPutUrl: vi.fn(),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(() => Promise.resolve()) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/modules/gate', () => ({ requireModule: async () => null }));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return {
    ...actual,
    requireAuth: async () => ({ userId: 'u1', tenantId: TENANT, isAdmin: true, isSuperAdmin: false, permissions: {} }),
    requirePerm: () => null,
  };
});
vi.mock('@/lib/api-error', () => ({
  apiError: (err: unknown) => NextResponse.json({ error: String(err) }, { status: 500 }),
}));

const listRoute = await import('@/app/api/tenant/documents/route');
const idRoute = await import('@/app/api/tenant/documents/[id]/route');

const viaQuery = () => (listRoute.DELETE as (r: NextRequest) => Promise<Response>)(
  new NextRequest(new URL(`http://localhost/api/tenant/documents?id=${DOC}`), { method: 'DELETE' }));
const viaId = () => (idRoute.DELETE as (r: NextRequest, c: unknown) => Promise<Response>)(
  new NextRequest(new URL(`http://localhost/api/tenant/documents/${DOC}`), { method: 'DELETE' }),
  { params: Promise.resolve({ id: DOC }) });

beforeEach(() => {
  h.events = [];
  h.updates = [];
  h.tombstoned = [{ id: DOC, s3Key: 'k/doc', s3Bucket: 'bkt' }];
  h.pending = [];
  h.failKeys = new Set();
});

describe.each([['DELETE /documents?id=', viaQuery], ['DELETE /documents/[id]', viaId]])('%s', (_name, del) => {
  it('tombstones a live tenant row with the pending flag, then deletes the object, then clears the flag', async () => {
    const res = await del();
    expect(res.status, await res.text()).toBe(200);
    expect(h.events).toEqual(['update:tombstone', 's3:k/doc@bkt', 'update:clear']);
    const [tomb, clear] = h.updates;
    expect(tomb!.sql).toMatch(/"tenant_id" = \$\d+ and "documents"\."deleted_at" is null/i);
    expect(tomb!.params).toEqual(expect.arrayContaining([DOC, TENANT]));
    expect(String(tomb!.set.metadata)).toContain('jsonb_build_object');
    expect(String(tomb!.set.metadata)).toContain('storage_delete_pending');
    expect(String(clear!.set.metadata)).toMatch(/\\"metadata\\" - \$1/);
    expect(String(clear!.set.metadata)).toContain('storage_delete_pending');
    expect(clear!.params).toEqual(expect.arrayContaining([DOC, TENANT]));
  });

  it('a failed object delete keeps the flag (so the quota still counts it) and still answers 200', async () => {
    h.failKeys.add('k/doc');
    const res = await del();
    expect(res.status).toBe(200);
    expect(h.events).toEqual(['update:tombstone', 's3:k/doc@bkt']);
  });

  it('retries an earlier failed delete for the tenant', async () => {
    h.pending = [{ id: OLD, s3Key: 'k/old', s3Bucket: 'bkt' }];
    await del();
    expect(h.events).toEqual(['update:tombstone', 's3:k/doc@bkt', 'update:clear', 's3:k/old@bkt', 'update:clear']);
    expect(h.updates[2]!.params).toContain(OLD);
  });

  it('a second delete of the same document is a 404 and touches no object', async () => {
    h.tombstoned = [];
    const res = await del();
    expect(res.status).toBe(404);
    expect(h.events.filter((e) => e.startsWith('s3:'))).toEqual([]);
  });
});

describe('the storage meter counts a document until its object is gone', () => {
  const src = readFileSync(join(process.cwd(), 'lib/usage/tracker.ts'), 'utf8');
  it('includes tombstoned rows still flagged pending', () => {
    expect(src).toContain('(${documents.deletedAt} IS NULL OR ${storageDeletePending()})');
  });

  it('the pending predicate reads the same flag the routes set', async () => {
    const { storageDeletePending, STORAGE_DELETE_PENDING } = await import('@/lib/storage/document-delete-flag');
    const q = render(storageDeletePending());
    expect(q.sql).toBe(`("documents"."metadata" ->> $1) = 'true'`);
    expect(q.params).toEqual([STORAGE_DELETE_PENDING]);
  });
});
