/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The contract PDF shows its total in the workspace currency (#5402).
 *
 * contracts has no currency column, so the PDF route passes the workspace
 * default_currency to the renderer instead of the renderer's USD default.
 * (The offer pages were fixed separately in #5413.) Stored data is not changed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { getTableName } from 'drizzle-orm';

const TENANT = '11111111-1111-4111-8111-111111111111';

const h = vi.hoisted(() => ({
  settings: {} as unknown,
  quoteRows: [] as Record<string, unknown>[],
  contract: null as Record<string, unknown> | null,
  pdfData: null as unknown,
  publicOffer: null as Record<string, unknown> | null,
}));

/** A chain that resolves by table, and for quotes by which clauses were used. */
function chain() {
  let table = '';
  const used = new Set<string>();
  const b: Record<string, unknown> = {};
  b.from = (t: object) => { table = getTableName(t as never); return b; };
  for (const m of ['leftJoin', 'innerJoin', 'where', 'orderBy', 'limit', 'offset', 'groupBy']) {
    b[m] = () => { used.add(m); return b; };
  }
  const result = (): unknown[] => {
    if (table === 'tenants') return [{ name: 'Acme', settings: h.settings }];
    if (table === 'contracts') return h.contract ? [h.contract] : [];
    if (table === 'quote_line_items') return [];
    if (table === 'quotes') {
      if (used.has('groupBy')) return [{ status: 'sent', n: 1, amount: 100 }];
      if (used.has('offset') || used.has('limit')) return h.quoteRows;
      return [{ value: h.quoteRows.length }];
    }
    return [];
  };
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
  return b;
}

vi.mock('@/drizzle/db', () => ({ db: { select: () => chain() } }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ userId: 'u-1', tenantId: TENANT, isAdmin: true, permissions: {} }),
  requirePerm: () => null,
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(() => Promise.resolve()) }));
vi.mock('@/lib/pdf/render', () => ({
  renderContractPdf: async (data: unknown) => { h.pdfData = data; return Buffer.from('%PDF'); },
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => null }));
vi.mock('@/lib/offers', async () => {
  const actual = await vi.importActual<typeof import('@/lib/offers')>('@/lib/offers');
  return { ...actual, findOfferByToken: async () => h.publicOffer };
});
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn({
    select: () => chain(),
    query: {
      contacts: { findFirst: async () => undefined },
      tenants: { findFirst: async () => ({ name: 'Acme', logoUrl: null, primaryColor: '#000', settings: h.settings }) },
      quotes: { findFirst: async () => ({ status: 'accepted' }) },
    },
  }),
}));

beforeEach(() => {
  h.settings = { default_currency: 'EUR' };
  h.quoteRows = [];
  h.contract = null;
  h.pdfData = null;
  h.publicOffer = null;
});

type Handler = (r: NextRequest, c?: unknown) => Promise<Response>;

describe('GET /api/tenant/contracts/[id]/pdf', () => {
  it('renders the contract total in the workspace currency', async () => {
    h.contract = { id: 'ct-1', title: 'MSA', contractNumber: 'C-1', totalValue: '5000.00' };
    const { GET } = await import('@/app/api/tenant/contracts/[id]/pdf/route');
    const res = await (GET as Handler)(new NextRequest('http://localhost/api/tenant/contracts/ct-1/pdf'), { params: Promise.resolve({ id: 'ct-1' }) });
    expect(res.status).toBe(200);
    expect(h.pdfData).toMatchObject({ currency: 'EUR', totalValue: '5000.00' });
  });
});

describe('mapContractToPdfData', () => {
  it('passes the currency through, and leaves it null when absent', async () => {
    const { mapContractToPdfData } = await import('@/lib/pdf/mappers');
    expect(mapContractToPdfData({ id: 'c', currency: 'GBP' }).currency).toBe('GBP');
    expect(mapContractToPdfData({ id: 'c' }).currency).toBeNull();
  });
});
