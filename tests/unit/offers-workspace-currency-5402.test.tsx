// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5402 — #5395 made invoices and quotes use the workspace currency, but the
 * offer pages (tenant list, tenant detail, the buyer's public page) still
 * formatted every amount as USD, and the offer APIs returned no currency.
 *
 * Pins: the list API sends each offer's own currency (the quote's
 * metadata.currency, else the workspace currency) plus the workspace currency
 * for the summary; the buyer's page and the list page render amounts in it;
 * a payload with no currency still renders USD, as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense, type ReactNode } from 'react';
import type { NextRequest } from 'next/server';

const H = vi.hoisted(() => ({
  settings: { default_currency: 'EUR' } as Record<string, unknown> | null,
  rows: [] as Array<Record<string, unknown>>,
  listResult: null as unknown,
}));

// Drizzle-shaped fake for GET /api/tenant/offers: the tenant read selects `settings`,
// the page read selects `quote_number`, the count reads `value`, the summary `status`.
vi.mock('@/drizzle/db', () => {
  const chain = (result: unknown) => {
    const c: Record<string, unknown> = {};
    for (const m of ['from', 'leftJoin', 'where', 'orderBy', 'limit', 'offset', 'groupBy']) c[m] = () => c;
    c['then'] = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, bad);
    return c;
  };
  return {
    db: {
      select: (fields: Record<string, unknown>) => {
        if ('settings' in fields) return chain([{ settings: H.settings }]);
        if ('quote_number' in fields) return chain(H.rows);
        if ('value' in fields) return chain([{ value: H.rows.length }]);
        return chain([{ status: 'sent', n: 2, amount: 1500 }]);
      },
    },
  };
});
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ tenantId: 't-1', userId: 'u-1', isAdmin: true, permissions: { all: true } }),
  requirePerm: () => null,
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (h: unknown) => h }));
vi.mock('@/lib/query/client', () => ({ useApiQuery: () => H.listResult }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

const row = (id: string, total: string, metadata: Record<string, unknown> | null) => ({
  id, quote_number: `Q-${id}`, title: `Offer ${id}`, status: 'sent', total_amount: total,
  expires_at: null, sent_at: null, accepted_at: null, declined_at: null, contact_id: null,
  deal_id: null, created_at: '2026-12-01T00:00:00Z', metadata, contact_name: 'Ada', contact_email: null,
});

beforeEach(() => {
  H.settings = { default_currency: 'EUR' };
  H.rows = [];
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// The route reads req.nextUrl.searchParams, which a plain Request does not carry.
const listRequest = () => {
  const url = new URL('http://localhost/api/tenant/offers');
  return Object.assign(new Request(url), { nextUrl: url }) as unknown as NextRequest;
};

describe('#5402 GET /api/tenant/offers sends a currency', () => {
  it("each offer gets its quote's currency, falling back to the workspace currency", async () => {
    H.rows = [row('1', '100', { currency: 'GBP' }), row('2', '200', null)];
    const { GET } = await import('@/app/api/tenant/offers/route');
    const res = await (GET as (r: NextRequest) => Promise<Response>)(
      listRequest(),
    );
    const body = await res.json() as { currency: string; offers: Array<{ id: string; currency: string }> };
    expect(body.currency).toBe('EUR');
    expect(body.offers.map((o) => [o.id, o.currency])).toEqual([['1', 'GBP'], ['2', 'EUR']]);
  });

  it('a workspace with no currency set answers USD', async () => {
    H.settings = null;
    H.rows = [row('1', '100', null)];
    const { GET } = await import('@/app/api/tenant/offers/route');
    const res = await (GET as (r: NextRequest) => Promise<Response>)(
      listRequest(),
    );
    const body = await res.json() as { currency: string; offers: Array<{ currency: string }> };
    expect(body.currency).toBe('USD');
    expect(body.offers[0]?.currency).toBe('USD');
  });
});

const wrap = (ui: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Suspense fallback={null}>{ui}</Suspense>
  </QueryClientProvider>,
);

const publicPayload = (currency?: string) => ({
  offer: {
    id: 'o1', quote_number: 'Q-1', title: 'Website rebuild', status: 'sent',
    subtotal: '1200', discount: '0', tax: '0', total_amount: '1200', expires_at: null,
    notes: null, terms: null, sent_at: null, accepted_at: null, declined_at: null, buyer_name: 'Ada',
    ...(currency ? { currency } : {}),
  },
  line_items: [{ id: 'l1', description: 'Design', quantity: '1', unit_price: '1200', total: '1200' }],
  seller: { name: 'Acme', logo: null, primary_color: '#7c3aed' },
});

describe("#5402 the buyer's offer page", () => {
  const show = async (payload: unknown) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })));
    const { default: PublicOfferPage } = await import('@/app/p/offers/[publicToken]/page');
    // act() lets the page's use(params) resolve, as the #2872 public-offer test does.
    await act(async () => { wrap(<PublicOfferPage params={Promise.resolve({ publicToken: 'tok-5402' })} />); });
    await screen.findByText('Website rebuild');
  };

  it('renders the amounts in the offer currency', async () => {
    await show(publicPayload('EUR'));
    expect(screen.getAllByText('€1,200.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('$1,200.00')).toBeNull();
  });

  it('still renders USD when the payload names no currency', async () => {
    await show(publicPayload());
    expect(screen.getAllByText('$1,200.00').length).toBeGreaterThan(0);
  });
});

describe('#5402 the tenant offers list', () => {
  it('formats each row in its own currency and the summary in the workspace currency', async () => {
    H.listResult = {
      data: {
        offers: [
          { ...row('1', '100', null), currency: 'GBP', public_token: null, sent_to_email: null, viewed_count: 0 },
          { ...row('2', '200', null), currency: 'EUR', public_token: null, sent_to_email: null, viewed_count: 0 },
        ],
        pagination: { page: 1, pageSize: 25, total: 2, pageCount: 1 },
        summary: { sent: { count: 2, amount: 300 } },
        currency: 'EUR',
      },
      isLoading: false, error: null, refetch: vi.fn(), isFetching: false,
    };
    const { default: OffersPage } = await import('@/app/tenant/offers/page');
    wrap(<OffersPage />);
    expect(screen.getByText('£100')).toBeTruthy();
    expect(screen.getByText('€200')).toBeTruthy();
    expect(screen.getByText('€300')).toBeTruthy();
    expect(screen.queryByText(/\$/)).toBeNull();
  });
});
