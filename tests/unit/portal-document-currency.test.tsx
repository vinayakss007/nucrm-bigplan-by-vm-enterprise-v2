// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The customer portal formatted every quote and invoice amount as USD, though
 * invoices carry a `currency` column and a quote records its currency in
 * metadata.currency (#5395). A customer quoted in euros saw dollars.
 *
 * Pins: GET /api/public/quotes sends each quote's currency (its own, else the
 * workspace's); the portal invoices page renders each invoice in its currency.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

const H = vi.hoisted(() => ({
  settings: { default_currency: 'EUR' } as Record<string, unknown> | null,
  quotes: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/portal-auth', () => ({
  resolvePortalIdentity: () => ({ tenantId: 't-1', contactId: 'c-1' }),
  resolvePortalContact: () => ({ id: 'c-1', tenantId: 't-1' }),
}));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: async (_t: string, _u: string, cb: (tx: unknown) => unknown) => cb({
    // The tenant read selects `settings`; the quote read selects the quote columns.
    select: (fields: Record<string, unknown>) => {
      const b: Record<string, unknown> = {};
      for (const k of ['from', 'where', 'orderBy']) b[k] = () => b;
      b.limit = async () => ('settings' in fields ? [{ settings: H.settings }] : H.quotes);
      return b;
    },
  }),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));
const mockRouter = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), back: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

import { QueryProvider } from '@/lib/query/client';
import PortalInvoicesPage from '@/app/portal/(protected)/invoices/page';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

async function portalQuotes(): Promise<Array<{ id: string; currency: string }>> {
  const { GET } = await import('@/app/api/public/quotes/route');
  const res = await GET(new Request('http://localhost/api/public/quotes') as never);
  return ((await res.json()) as { data: Array<{ id: string; currency: string }> }).data;
}

describe('GET /api/public/quotes sends each quote\'s currency', () => {
  it("uses the quote's own currency, else the workspace currency", async () => {
    H.settings = { default_currency: 'EUR' };
    H.quotes = [{ id: 'q1', metadata: { currency: 'GBP' } }, { id: 'q2', metadata: null }];
    expect((await portalQuotes()).map((q) => [q.id, q.currency])).toEqual([['q1', 'GBP'], ['q2', 'EUR']]);
  });

  it('is USD when neither the quote nor the workspace names one', async () => {
    H.settings = null;
    H.quotes = [{ id: 'q1', metadata: {} }];
    expect((await portalQuotes())[0]?.currency).toBe('USD');
  });
});

describe('the portal invoices page', () => {
  const mount = (currency: string | null) => {
    localStorage.setItem('portal_session', JSON.stringify({ email: 'c@corp.test', name: 'C', permissions: { invoices: true } }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ data: [{ id: 'i1', invoiceNumber: 'INV-1', status: 'sent', totalAmount: '1250.00', amountPaid: '0', balanceDue: '1250.00', currency, issueDate: '2026-01-05', dueDate: '2026-02-04', paidAt: null }] }),
    })));
    render(<QueryProvider><PortalInvoicesPage /></QueryProvider>);
  };

  it('renders an invoice in its own currency', async () => {
    mount('EUR');
    expect(await screen.findByText('€1,250')).toBeTruthy();
  });

  it('renders USD for an invoice with no currency', async () => {
    mount(null);
    expect(await screen.findByText('$1,250')).toBeTruthy();
  });
});
