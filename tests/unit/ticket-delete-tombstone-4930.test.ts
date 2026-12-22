/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4930 — the ticket soft delete must opt into tombstones for its own UPDATE.
 *
 * 0146 appended `deleted_at IS NULL OR app.include_deleted = 'true'` to every
 * armed policy's WITH CHECK. A soft delete flips deleted_at, so the NEW row is
 * a tombstone and the check refuses it with 42501 unless the transaction sets
 * the GUC. These tests pin the order (GUC before the update, inside one
 * transaction), the tenant+id filter, and that a row the policy did not admit
 * is answered 404 instead of a false "deleted: true".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const TICKET = '55555555-5555-4555-8555-555555555555';
const dialect = new PgDialect({} as never);

const H = vi.hoisted(() => ({
  /** Statements in execution order: 'guc', then 'update'. */
  order: [] as string[],
  where: null as unknown,
  /** `.returning()` answers, one per DELETE call. */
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

const db: Record<string, unknown> = {
  transaction: vi.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
};

// Deferred read: the factory is hoisted above the `db` literal.
vi.mock('@/drizzle/db', () => ({
  db: new Proxy({}, { get: (_target, property) => db[property as string] }),
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ tenantId: TENANT, userId: USER }),
  requirePerm: () => null,
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(handler: T): T => handler }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: H.logError }));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const { DELETE } = await import('@/app/api/tenant/tickets/[id]/route');

function call() {
  return (DELETE as (r: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>)(
    new NextRequest(`http://localhost/api/tenant/tickets/${TICKET}`, { method: 'DELETE' }),
    { params: Promise.resolve({ id: TICKET }) },
  );
}

beforeEach(() => {
  H.order.length = 0;
  H.where = null;
  H.returning = [];
  vi.clearAllMocks();
});

describe('DELETE /api/tenant/tickets/[id]', () => {
  it('sets the tombstone GUC before the soft-delete update, in one transaction', async () => {
    H.returning = [[{ id: TICKET }]];

    const res = await call();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { id: TICKET, deleted: true } });
    expect(H.order).toEqual(['guc', 'update']);

    const rendered = dialect.sqlToQuery(H.where as never);
    expect(rendered.sql).toContain('"support_tickets"."tenant_id" =');
    expect(rendered.sql).toContain('"support_tickets"."id" =');
    expect(rendered.params).toContain(TENANT);
    expect(rendered.params).toContain(TICKET);
    expect(H.logError).not.toHaveBeenCalled();
  });

  it('answers 404 when the policy admitted no row, instead of claiming a delete', async () => {
    H.returning = [[]];

    const res = await call();

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'Ticket not found' } });
  });
});
