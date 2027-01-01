/**
 * Flow review: the deal page listed the 100 newest invoices and filtered them in
 * the browser (the API had no deal filter), and POST /api/tenant/invoices ignored
 * deal_id, so an invoice made for a deal never showed on it. GET now filters on
 * dealId / deal_id; POST stores a deal_id that names a live deal of the workspace.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { type NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const TENANT = 'a1111111-1111-4111-8111-111111111111';
const DEAL = 'd2222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({
  invoiceInserts: [] as Array<Record<string, unknown>>,
  dealRows: [] as unknown[],
  listWhere: null as unknown,
}));

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: () => Promise.resolve({ tenantId: TENANT, userId: 'u-1' }),
  requireCsrf: () => null,
  requirePerm: () => null,
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: () => Promise.resolve(null) }));
vi.mock('@/lib/errors-server', () => ({ logError: () => Promise.resolve() }));

vi.mock('@/drizzle/db', async () => {
  const { invoices, deals } = await import('@/drizzle/schema');
  const tx = {
    execute: async () => undefined,
    select: () => ({ from: () => ({ where: () => Promise.resolve([{ maxNum: 4 }]) }) }),
    insert: (table: unknown) => ({
      values: (v: unknown) => {
        if (table === invoices) {
          const row = v as Record<string, unknown>;
          h.invoiceInserts.push(row);
          return { returning: async () => [{ id: 'inv-1', ...row }] };
        }
        return Promise.resolve();
      },
    }),
  };
  const db = {
    select: () => ({
      from: (t: unknown) => ({
        where: (w: unknown) => {
          if (t === deals) return { limit: async () => h.dealRows };
          if (t === invoices) h.listWhere = w;
          const rows = Promise.resolve([{ count: 0 }]);
          return Object.assign(rows, { orderBy: () => ({ limit: () => ({ offset: async () => [] }) }) });
        },
      }),
    }),
    transaction: async (cb: (t: typeof tx) => unknown) => cb(tx),
  };
  return { db };
});

import { GET, POST } from '@/app/api/tenant/invoices/route';

const post = (body: unknown) => new Request('http://localhost.test/api/tenant/invoices', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}) as unknown as NextRequest;

const LINE = [{ description: 'x', quantity: 1, unit_price: 100 }];

beforeEach(() => {
  h.invoiceInserts = [];
  h.dealRows = [];
  h.listWhere = null;
});

describe('invoices know their deal', () => {
  it('POST stores a deal_id that names a live deal of the workspace', async () => {
    h.dealRows = [{ id: DEAL }];
    const res = await POST(post({ issue_date: '2026-01-05', deal_id: DEAL, line_items: LINE }));
    expect(res.status).toBe(201);
    expect(h.invoiceInserts[0]!.dealId).toBe(DEAL);
  });

  it('POST refuses an unknown deal_id and writes nothing', async () => {
    const res = await POST(post({ issue_date: '2026-01-05', deal_id: DEAL, line_items: LINE }));
    expect(res.status).toBe(400);
    expect(h.invoiceInserts).toEqual([]);
  });

  it('POST without a deal stores none (unchanged)', async () => {
    await POST(post({ issue_date: '2026-01-05', line_items: LINE }));
    expect(h.invoiceInserts[0]!.dealId).toBeNull();
  });

  it.each(['dealId', 'deal_id'])('GET ?%s= filters on the deal in SQL', async (param) => {
    const res = await GET(new Request(`http://localhost.test/api/tenant/invoices?${param}=${DEAL}`) as unknown as NextRequest);
    expect(res.status).toBe(200);
    const q = new PgDialect().sqlToQuery(h.listWhere as SQL);
    expect(q.sql).toContain('"deal_id" = $');
    expect(q.params).toContain(DEAL);
  });
});
