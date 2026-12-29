/**
 * Per-line tax reaches the invoice total. Each line's tax was stored on the line, but the header used only
 * the document-level rate, so an API client sending an 18% line got a tax-free total that did not reconcile
 * with its own lines. A document-level rate still wins when both are sent.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { type NextRequest } from 'next/server';

const TENANT = 'a1111111-1111-4111-8111-111111111111';

const h = vi.hoisted(() => ({
  lineInserts: [] as Array<Array<Record<string, unknown>>>,
  invoiceInserts: [] as Array<Record<string, unknown>>,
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
  const { invoices, invoiceLineItems } = await import('@/drizzle/schema');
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
        if (table === invoiceLineItems) {
          h.lineInserts.push(v as Array<Record<string, unknown>>);
        }
        return Promise.resolve();
      },
    }),
  };
  const db = {
    select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
    transaction: async (cb: (t: typeof tx) => unknown) => cb(tx),
  };
  return { db };
});

import { POST } from '@/app/api/tenant/invoices/route';

function post(body: unknown) {
  return new Request('http://localhost.test/api/tenant/invoices', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  h.lineInserts = [];
  h.invoiceInserts = [];
});

describe('POST /api/tenant/invoices — line tax reaches the header', () => {
  it('sums per-line tax into tax and total when no document rate is sent', async () => {
    const res = await POST(post({
      issue_date: '2026-01-05',
      line_items: [
        { description: 'retainer', quantity: 1, unit_price: 1200, tax_rate: 18 },
        { description: 'exempt', quantity: 2, unit_price: 50 },
      ],
    }));
    expect(res.status).toBe(201);
    const header = h.invoiceInserts[0]!;
    expect(header.subtotal).toBe('1300.00');
    expect(header.taxAmount).toBe('216.00');
    expect(header.totalAmount).toBe('1516.00');
    const lineTax = h.lineInserts[0]!.reduce((s, l) => s + Number(l.taxAmount), 0);
    expect(lineTax, 'header tax reconciles with the stored line taxes').toBe(Number(header.taxAmount));
  });

  it('a document-level rate still wins over line rates', async () => {
    await POST(post({ issue_date: '2026-01-05', tax_rate: 10, line_items: [{ description: 'x', quantity: 1, unit_price: 100, tax_rate: 18 }] }));
    const header = h.invoiceInserts[0]!;
    expect(header.taxAmount).toBe('10.00');
    expect(header.totalAmount).toBe('110.00');
  });

  it('no rates anywhere means no tax (unchanged)', async () => {
    await POST(post({ issue_date: '2026-01-05', line_items: [{ description: 'x', quantity: 3, unit_price: 10 }] }));
    expect(h.invoiceInserts[0]!.taxAmount).toBe('0.00');
    expect(h.invoiceInserts[0]!.totalAmount).toBe('30.00');
  });
});
