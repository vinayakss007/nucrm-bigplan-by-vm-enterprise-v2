/**
 * Runtime audit 2026-12-29 (G5): an order could not become an invoice; the list's
 * "Create Invoice" button opened the order create modal instead.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const TENANT = 'a1111111-1111-4111-8111-111111111111';
const ORDER = 'c3333333-3333-4333-8333-333333333333';

const m = vi.hoisted(() => {
  const T = (name: string) => ({ __table: name, id: `${name}.id`, tenantId: `${name}.tenant_id`, deletedAt: `${name}.deleted_at`, orderId: `${name}.order_id`, invoiceNumber: `${name}.invoice_number` });
  const tables = { orders: T('orders'), orderLineItems: T('order_line_items'), invoices: T('invoices'), invoiceLineItems: T('invoice_line_items'), activities: T('activities') };
  const state = {
    order: null as Row | null,
    lines: [] as Row[],
    invoices: [] as Row[],
    invoiceLines: [] as Row[],
    orderUpdates: [] as Row[],
    locked: false,
    quoteTaken: false,
  };
  const selectChain = (rowsFor: (table: unknown, fields?: Record<string, unknown>) => unknown[], fields?: Record<string, unknown>) => {
    let table: unknown;
    const chain: Record<string, unknown> = {};
    chain.from = (t: unknown) => { table = t; return chain; };
    chain.where = () => chain;
    chain.for = (mode: string) => { if (mode === 'update') state.locked = true; return chain; };
    chain.limit = () => Promise.resolve(rowsFor(table, fields));
    chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(rowsFor(table, fields)).then(resolve);
    return chain;
  };
  const tx = {
    execute: vi.fn(async () => undefined),
    select: vi.fn((fields?: Record<string, unknown>) => selectChain((t, f) => {
      if (t === tables.orders) return state.order ? [state.order] : [];
      if (t === tables.orderLineItems) return state.lines;
      if (t === tables.invoices) return f && 'maxNum' in f ? [{ maxNum: 4 }] : (state.quoteTaken ? [{ id: 'inv-first' }] : []);
      return [];
    }, fields)),
    insert: vi.fn((t: unknown) => ({
      values: (rows: unknown) => {
        const list = (Array.isArray(rows) ? rows : [rows]) as Row[];
        if (t === tables.invoiceLineItems) { state.invoiceLines.push(...list); return Promise.resolve(undefined); }
        state.invoices.push(...list);
        return { returning: async () => list.map(r => ({ ...r, id: 'inv-new' })) };
      },
    })),
    update: vi.fn(() => ({
      set: (v: Row) => ({ where: () => { state.orderUpdates.push(v); return Promise.resolve(undefined); } }),
    })),
  };
  const db = {
    transaction: vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
    insert: vi.fn(() => ({ values: () => Promise.resolve(undefined) })),
  };
  return { state, tables, db };
});

vi.mock('@/drizzle/db', () => ({ db: m.db }));
vi.mock('@/drizzle/schema', () => m.tables);
vi.mock('drizzle-orm', () => ({
  eq: vi.fn((a: unknown, b: unknown) => ({ eq: [a, b] })),
  and: vi.fn((...p: unknown[]) => ({ and: p })),
  isNull: vi.fn((a: unknown) => ({ isNull: a })),
  sql: vi.fn((strings: unknown, ...values: unknown[]) => ({ strings, values })),
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ tenantId: TENANT, userId: 'member-1' })),
  requirePerm: vi.fn(() => undefined),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => undefined) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <H>(h: H): H => h }));
vi.mock('@/lib/api/validate', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/validate')>('@/lib/api/validate');
  return { ...actual, readJsonBody: vi.fn(async () => ({})) };
});
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }));

import { POST } from '@/app/api/tenant/orders/[id]/convert-to-invoice/route';

async function convert() {
  const req = new Request(`http://localhost:3000/api/tenant/orders/${ORDER}/convert-to-invoice`, { method: 'POST', body: '{}' }) as unknown as NextRequest;
  const res = await (POST as unknown as (r: NextRequest, c: unknown) => Promise<Response>)(req, { params: Promise.resolve({ id: ORDER }) });
  return { status: res.status, body: await res.json() as Row };
}

const baseOrder = (over: Row = {}): Row => ({
  id: ORDER, tenantId: TENANT, orderNumber: 'ORD-00007', title: 'Spring kit', status: 'confirmed',
  contactId: 'ct-1', companyId: 'co-1', quoteId: 'q-1', invoiceId: null,
  subtotal: '120.00', discountAmount: '0', taxAmount: '0', totalAmount: '120.00', notes: null, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(m.state, { order: null, lines: [], invoices: [], invoiceLines: [], orderUpdates: [], locked: false, quoteTaken: false });
});

describe('POST /api/tenant/orders/[id]/convert-to-invoice', () => {
  it('creates a draft invoice from the order, copies its lines and links both ways', async () => {
    m.state.order = baseOrder();
    m.state.lines = [
      { description: 'A', itemType: 'product', quantity: '2', unitPrice: '50.00', total: '100.00', sortOrder: 0 },
      { description: 'B', itemType: 'service', quantity: '1', unitPrice: '20.00', total: '20.00', sortOrder: 1 },
    ];
    const { status, body } = await convert();
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, invoiceId: 'inv-new', invoiceNumber: 'INV-00005' });
    expect(m.state.locked).toBe(true);
    expect(m.state.invoices[0]).toMatchObject({
      tenantId: TENANT, orderId: ORDER, quoteId: 'q-1', contactId: 'ct-1', companyId: 'co-1',
      status: 'draft', totalAmount: '120.00', balanceDue: '120.00', amountPaid: '0',
    });
    expect(m.state.invoiceLines.map(l => l.total)).toEqual(['100.00', '20.00']);
    expect(m.state.invoiceLines.every(l => l.invoiceId === 'inv-new' && l.tenantId === TENANT)).toBe(true);
    expect(m.state.orderUpdates[0]).toMatchObject({ invoiceId: 'inv-new' });
  });

  it('a second order from an already-invoiced quote is invoiced without the quote link', async () => {
    m.state.order = baseOrder();
    m.state.quoteTaken = true;
    const { status } = await convert();
    expect(status).toBe(200);
    expect(m.state.invoices[0]).toMatchObject({ orderId: ORDER, quoteId: undefined });
  });

  it('a second conversion answers 409 with the existing invoice and writes nothing', async () => {
    m.state.order = baseOrder({ invoiceId: 'inv-old' });
    const { status, body } = await convert();
    expect(status).toBe(409);
    expect(body.invoiceId).toBe('inv-old');
    expect(m.state.invoices).toHaveLength(0);
    expect(m.state.orderUpdates).toHaveLength(0);
  });

  it('404s an order that is not this tenant\'s', async () => {
    expect((await convert()).status).toBe(404);
    expect(m.state.invoices).toHaveLength(0);
  });

  it('refuses a cancelled or refunded order', async () => {
    for (const s of ['cancelled', 'refunded']) {
      m.state.order = baseOrder({ status: s });
      expect((await convert()).status).toBe(409);
    }
    expect(m.state.invoices).toHaveLength(0);
  });
});
