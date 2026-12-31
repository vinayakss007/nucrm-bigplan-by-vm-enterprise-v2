// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5402 follow-up: the offers summary summed total_amount per status across
 * every currency, so €1,000 and £500 showed as "€1,500". The summary now
 * groups by status and currency: `amount` totals only the offers in the
 * workspace currency, and `other_currency_count` counts the rest, which the
 * cards show as "+ N offers in other currencies".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense, type ReactNode } from 'react';
import type { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const H = vi.hoisted(() => ({
  settings: { default_currency: 'EUR' } as Record<string, unknown> | null,
  summaryRows: [] as Array<Record<string, unknown>>,
  summaryFields: null as Record<string, unknown> | null,
  groupBy: [] as unknown[],
  listResult: null as unknown,
}));

vi.mock('@/drizzle/db', () => {
  const chain = (result: unknown, onGroupBy?: (args: unknown[]) => void) => {
    const c: Record<string, unknown> = {};
    for (const m of ['from', 'leftJoin', 'where', 'orderBy', 'limit', 'offset']) c[m] = () => c;
    c['groupBy'] = (...args: unknown[]) => { onGroupBy?.(args); return c; };
    c['then'] = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, bad);
    return c;
  };
  return {
    db: {
      select: (fields: Record<string, unknown>) => {
        if ('settings' in fields) return chain([{ settings: H.settings }]);
        if ('quote_number' in fields) return chain([]);
        if ('value' in fields) return chain([{ value: 0 }]);
        H.summaryFields = fields;
        return chain(H.summaryRows, (args) => { H.groupBy = args; });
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

beforeEach(() => {
  H.settings = { default_currency: 'EUR' };
  H.summaryRows = [];
  H.summaryFields = null;
  H.groupBy = [];
});
afterEach(() => { cleanup(); });

const listRequest = () => {
  const url = new URL('http://localhost/api/tenant/offers');
  return Object.assign(new Request(url), { nextUrl: url }) as unknown as NextRequest;
};
const getSummary = async () => {
  const { GET } = await import('@/app/api/tenant/offers/route');
  const res = await (GET as (r: NextRequest) => Promise<Response>)(listRequest());
  return (await res.json() as { summary: Record<string, unknown> }).summary;
};

describe('GET /api/tenant/offers summary does not add currencies together', () => {
  it('groups the summary by status and metadata currency', async () => {
    await getSummary();
    const dialect = new PgDialect();
    expect(dialect.sqlToQuery(H.summaryFields!['currency'] as SQL).sql).toContain(`->>'currency'`);
    expect(H.groupBy).toHaveLength(2);
    expect(dialect.sqlToQuery(H.groupBy[1] as SQL).sql).toContain(`->>'currency'`);
  });

  it('totals the workspace currency and counts the others', async () => {
    H.summaryRows = [
      { status: 'sent', currency: 'EUR', n: 2, amount: '1000' },
      { status: 'sent', currency: 'GBP', n: 1, amount: '500' },
      { status: 'sent', currency: 'USD', n: 3, amount: '900' },
      { status: 'accepted', currency: 'GBP', n: 1, amount: '70' },
    ];
    expect(await getSummary()).toEqual({
      sent: { count: 6, amount: 1000, other_currency_count: 4 },
      accepted: { count: 1, amount: 0, other_currency_count: 1 },
    });
  });

  it('a quote with no or an invalid currency counts as the workspace currency, as its row does', async () => {
    H.summaryRows = [
      { status: 'draft', currency: null, n: 2, amount: '100' },
      { status: 'draft', currency: 'eur', n: 1, amount: '50' },
      { status: 'draft', currency: 'nope', n: 1, amount: '25' },
    ];
    expect(await getSummary()).toEqual({ draft: { count: 4, amount: 175, other_currency_count: 0 } });
  });
});

const wrap = (ui: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Suspense fallback={null}>{ui}</Suspense>
  </QueryClientProvider>,
);

describe('the offers list summary cards', () => {
  const show = async (summary: Record<string, unknown>) => {
    H.listResult = {
      data: { offers: [], pagination: { page: 1, pageSize: 25, total: 0, pageCount: 1 }, summary, currency: 'EUR' },
      isLoading: false, error: null, refetch: vi.fn(), isFetching: false,
    };
    const { default: OffersPage } = await import('@/app/tenant/offers/page');
    wrap(<OffersPage />);
  };

  it('shows the workspace-currency total and how many offers are in other currencies', async () => {
    await show({
      sent: { count: 3, amount: 1000, other_currency_count: 1 },
      viewed: { count: 2, amount: 200, other_currency_count: 1 },
      accepted: { count: 1, amount: 0, other_currency_count: 1 },
      declined: { count: 1, amount: 40, other_currency_count: 0 },
    });
    expect(screen.getByText('€1,200 + 2 offers in other currencies')).toBeTruthy();
    expect(screen.getByText('€0 + 1 offer in another currency')).toBeTruthy();
    expect(screen.getByText('€40')).toBeTruthy();
  });

  it('a summary without the count (older API) shows the plain total', async () => {
    await show({ draft: { count: 1, amount: 300 } });
    expect(screen.getByText('€300')).toBeTruthy();
    expect(screen.queryByText(/other currenc/)).toBeNull();
  });
});
