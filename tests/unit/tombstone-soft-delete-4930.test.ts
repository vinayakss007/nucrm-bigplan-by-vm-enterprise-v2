/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4930 (follow-up to #4941) — every soft delete opts into tombstones for its
 * own UPDATE.
 *
 * 0146 appended `deleted_at IS NULL OR app.include_deleted = 'true'` to every
 * armed policy's WITH CHECK. Flipping `deleted_at` makes the NEW row a
 * tombstone, so the statement is refused with 42501 unless the transaction sets
 * the GUC first. `withSoftDelete` is the one place that does it; these tests pin
 * the order and that the routes which reported the error use it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const AUTOMATION = '44444444-4444-4444-8444-444444444444';
const dialect = new PgDialect({} as never);

const H = vi.hoisted(() => ({
  /** Statements in execution order: 'guc', then the write. */
  order: [] as string[],
  where: null as unknown,
  returning: [] as unknown[][],
  logError: vi.fn(async () => undefined),
}));

const tx: Record<string, unknown> = {
  execute: vi.fn(async () => {
    H.order.push('guc');
    return { rows: [] };
  }),
  update: vi.fn(() => {
    H.order.push('update');
    const node: Record<string, unknown> = {
      set: () => node,
      where: (predicate: unknown) => {
        H.where = predicate;
        return node;
      },
      returning: () => Promise.resolve(H.returning.shift() ?? []),
    };
    return node;
  }),
};

vi.mock('@/drizzle/db', () => ({
  db: {
    transaction: async (cb: (t: unknown) => unknown) => cb(tx),
  },
}));
vi.mock('@/lib/db/rls', () => ({
  setIncludeDeleted: async (handle: unknown) => {
    H.order.push(handle === tx ? 'guc' : 'guc-wrong-handle');
  },
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ tenantId: TENANT, userId: USER, isAdmin: true }),
  requirePerm: () => null,
  requireModule: async () => null,
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(handler: T): T => handler }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: H.logError }));

const { withSoftDelete } = await import('@/lib/db/soft-delete');
const { DELETE } = await import('@/app/api/tenant/automations/[id]/route');

beforeEach(() => {
  H.order.length = 0;
  H.where = null;
  H.returning = [];
  vi.clearAllMocks();
});

describe('withSoftDelete (#4930)', () => {
  it('arms the tombstone GUC on the same transaction before the write', async () => {
    const result = await withSoftDelete(async (t) => {
      H.order.push('write');
      return t === tx ? 'row' : 'wrong-handle';
    });
    expect(result).toBe('row');
    expect(H.order).toEqual(['guc', 'write']);
  });
});

describe('DELETE /api/tenant/automations/[id]', () => {
  const call = () => (DELETE as (r: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>)(
    new NextRequest(`http://localhost/api/tenant/automations/${AUTOMATION}`, { method: 'DELETE' }),
    { params: Promise.resolve({ id: AUTOMATION }) },
  );

  it('opts in before the soft-delete update, filtered by tenant and id', async () => {
    H.returning = [[{ id: AUTOMATION }]];

    const res = await call();

    expect(res.status).toBe(200);
    expect(H.order).toEqual(['guc', 'update']);
    const rendered = dialect.sqlToQuery(H.where as never);
    expect(rendered.sql).toContain('"automations"."id" =');
    expect(rendered.sql).toContain('"automations"."tenant_id" =');
    expect(rendered.params).toContain(TENANT);
    expect(rendered.params).toContain(AUTOMATION);
    expect(H.logError).not.toHaveBeenCalled();
  });

  it('answers 404 when no row was admitted instead of a false success', async () => {
    H.returning = [[]];
    const res = await call();
    expect(res.status).toBe(404);
  });
});

describe('the reported routes all funnel through withSoftDelete (#4930)', () => {
  it.each([
    'app/api/tenant/quotes/[id]/route.ts',
    'app/api/tenant/invoices/[id]/route.ts',
    'app/api/tenant/automations/[id]/route.ts',
  ])('%s', (file) => {
    expect(readFileSync(join(process.cwd(), file), 'utf8')).toMatch(/withSoftDelete\(/);
  });
});
