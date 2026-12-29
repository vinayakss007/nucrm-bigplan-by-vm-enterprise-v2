/**
 * Runtime audit 2026-12-29 (workflow gap G5): "Convert to Order" copied the quote's
 * title, contact and lines but never recorded the quote, so the order was a dead end.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { orderPayload } from '@/lib/billing/create-payloads';

type Row = Record<string, unknown>;
const TENANT = 'a1111111-1111-4111-8111-111111111111';
const QUOTE = 'b2222222-2222-4222-8222-222222222222';

const m = vi.hoisted(() => {
  const state: { orders: Row[]; quoteRows: Row[]; quoteWhere: unknown[] } = { orders: [], quoteRows: [], quoteWhere: [] };
  const ordersTable = { __table: 'orders' };
  const linesTable = { __table: 'order_line_items' };
  const quotesTable = { __table: 'quotes', id: 'quotes.id', tenantId: 'quotes.tenant_id', deletedAt: 'quotes.deleted_at' };
  const tx = {
    execute: vi.fn(async () => undefined),
    select: vi.fn(() => {
      const chain: Record<string, unknown> = {};
      chain.from = () => chain;
      chain.where = () => Promise.resolve([{ maxNum: 0 }]);
      return chain;
    }),
    insert: vi.fn((table: unknown) => ({
      values: (rows: unknown) => {
        const list = (Array.isArray(rows) ? rows : [rows]) as Row[];
        if (table === linesTable) return Promise.resolve(undefined);
        state.orders.push(...list);
        return { returning: async () => [{ id: 'ord-new', orderNumber: list[0]?.orderNumber }] };
      },
    })),
  };
  const db = {
    transaction: vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
    // The quote ownership check runs on db before the transaction.
    select: vi.fn(() => {
      const chain: Record<string, unknown> = {};
      chain.from = () => chain;
      chain.where = (w: unknown) => { state.quoteWhere.push(w); return chain; };
      chain.limit = () => Promise.resolve(state.quoteRows);
      return chain;
    }),
  };
  return { state, db, ordersTable, linesTable, quotesTable };
});

vi.mock('@/drizzle/db', () => ({ db: m.db }));
vi.mock('@/drizzle/schema', () => ({
  orders: { ...m.ordersTable, tenantId: 'orders.tenant_id', orderNumber: 'orders.order_number', deletedAt: 'orders.deleted_at' },
  orderLineItems: m.linesTable,
  quotes: m.quotesTable,
}));
vi.mock('drizzle-orm', () => ({
  eq: vi.fn((a: unknown, b: unknown) => ({ eq: [a, b] })),
  and: vi.fn((...p: unknown[]) => ({ and: p })),
  isNull: vi.fn((a: unknown) => ({ isNull: a })),
  desc: vi.fn((a: unknown) => ({ desc: a })),
  count: vi.fn(() => ({ count: true })),
  sql: vi.fn((strings: unknown, ...values: unknown[]) => ({ strings, values })),
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ tenantId: TENANT, userId: 'member-1' })),
  requirePerm: vi.fn(() => undefined),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => undefined) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <H>(handler: H): H => handler }));
vi.mock('@/lib/api/validate', () => ({
  readJsonBody: vi.fn(async (req: { json(): Promise<unknown> }) => req.json()),
  validateBody: vi.fn((_schema: unknown, raw: unknown) => ({ data: raw })),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

import { POST } from '@/app/api/tenant/orders/route';

async function post(body: Row) {
  const req = new Request('http://localhost:3000/api/tenant/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ line_items: [{ description: 'x', quantity: 1, unit_price: 10 }], ...body }),
  }) as unknown as NextRequest;
  return POST(req);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.state.orders = [];
  m.state.quoteRows = [];
  m.state.quoteWhere = [];
});

describe('POST /api/tenant/orders links the source quote', () => {
  it('stores quote_id when the quote is this tenant\'s', async () => {
    m.state.quoteRows = [{ id: QUOTE }];
    const res = await post({ quote_id: QUOTE });
    expect(res.status).toBe(201);
    expect(m.state.orders[0]?.quoteId).toBe(QUOTE);
    expect(JSON.stringify(m.state.quoteWhere)).toContain(TENANT);
  });

  it('refuses a quote that is not found in the tenant, and inserts nothing', async () => {
    const res = await post({ quote_id: QUOTE });
    expect(res.status).toBe(400);
    expect(m.state.orders).toHaveLength(0);
  });

  it('an order without a quote stays unlinked and skips the check', async () => {
    const res = await post({});
    expect(res.status).toBe(201);
    expect(m.state.orders[0]?.quoteId).toBeNull();
    expect(m.db.select).not.toHaveBeenCalled();
  });
});

describe('orderPayload', () => {
  const draft = { title: 'T', contactId: '', expectedDeliveryDate: '', notes: '', items: [] };
  it('sends quote_id only when the draft came from a quote', () => {
    expect(orderPayload({ ...draft, quoteId: QUOTE })).toMatchObject({ quote_id: QUOTE });
    expect(orderPayload({ ...draft, quoteId: '' })).not.toHaveProperty('quote_id');
    expect(orderPayload(draft)).not.toHaveProperty('quote_id');
  });
});
