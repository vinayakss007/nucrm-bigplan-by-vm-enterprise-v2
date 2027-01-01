// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5402 — the document list pages (invoices, orders, quotes) rendered each
 * row's Amount with a literal `$` + toFixed, even after the detail pages,
 * PDFs and summary cards were made currency-aware. A EUR invoice row read
 * "$100.00". These tests pin the row cell to the document's own currency
 * (invoices: currency column; quotes: metadata.currency) with the workspace
 * currency as the fallback, and orders to the workspace currency (orders have
 * no currency column).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';

const registry = vi.hoisted(() => ({ byUrl: {} as Record<string, unknown> }));

vi.mock('@/lib/query/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/query/client')>();
  return {
    ...actual,
    // Match the base path whether or not the page appends a query string.
    useApiQuery: (_key: unknown, url: string) => {
      const hit = Object.keys(registry.byUrl).find(
        (k) => url === k || url.startsWith(`${k}?`),
      );
      return (
        (hit ? registry.byUrl[hit] : undefined) ?? {
          data: undefined,
          error: null,
          isLoading: false,
          refetch: vi.fn(),
        }
      );
    },
  };
});
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_message: string, fn: () => unknown) => fn(),
  ConfirmDialog: () => null,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/tenant',
}));

import InvoicesPage from '@/app/tenant/invoices/page';
import OrdersPage from '@/app/tenant/orders/page';
import QuotesPage from '@/app/tenant/quotes/page';
import { WorkspaceCurrencyProvider } from '@/hooks/use-workspace-currency';

const NOW = '2026-03-04T10:00:00.000Z';
const contactRows = {
  data: [{ id: 'ct1', first_name: 'Kestrel', last_name: 'Vane', email: 'kestrel@example.test' }],
  total: 1,
  offset: 0,
  limit: 200,
};
const ok = (data: unknown) => ({ data, error: null, isLoading: false, refetch: vi.fn() });

const tree = (node: ReactNode, workspaceCurrency?: string) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {workspaceCurrency ? (
      <WorkspaceCurrencyProvider currency={workspaceCurrency}>{node}</WorkspaceCurrencyProvider>
    ) : (
      node
    )}
  </QueryClientProvider>
);
const renderPage = (node: ReactNode, workspaceCurrency?: string) => {
  cleanup();
  return render(tree(node, workspaceCurrency));
};

/** Scope assertions to the <tr> that carries the document's number. */
const rowFor = (numberText: string) => {
  const el = screen.getByText(numberText);
  const row = el.closest('tr');
  if (!row) throw new Error(`no table row found for ${numberText}`);
  return within(row);
};

beforeEach(() => {
  registry.byUrl = { '/api/tenant/contacts': ok(contactRows) };
  vi.clearAllMocks();
});
afterEach(() => cleanup());

describe('invoices list row currency (#5402)', () => {
  it('renders a row in the invoice currency, not a literal $', () => {
    registry.byUrl['/api/tenant/invoices'] = ok({
      data: [
        {
          id: 'i1', invoiceNumber: 'INV-EUR-1', title: 'EU retainer', status: 'sent',
          issueDate: NOW, dueDate: NOW, totalAmount: '100.00', balanceDue: '100.00',
          currency: 'EUR', contactId: 'ct1',
        },
      ],
    });
    renderPage(<InvoicesPage />);
    expect(rowFor('INV-EUR-1').getByText('€100.00')).toBeTruthy();
  });

  it('falls back to the workspace currency when the row has no currency', () => {
    registry.byUrl['/api/tenant/invoices'] = ok({
      data: [
        {
          id: 'i2', invoiceNumber: 'INV-USD-1', title: 'US retainer', status: 'paid',
          issueDate: NOW, dueDate: NOW, totalAmount: '50.00', balanceDue: '0.00',
          contactId: 'ct1',
        },
      ],
    });
    renderPage(<InvoicesPage />, 'USD');
    expect(rowFor('INV-USD-1').getByText('$50.00')).toBeTruthy();
  });
});

describe('orders list row currency (#5402)', () => {
  it('renders the row in the workspace currency (orders have no currency column)', () => {
    registry.byUrl['/api/tenant/orders'] = ok({
      orders: [
        {
          id: 'o1', orderNumber: 'SO-GBP-1', title: 'UK order', status: 'confirmed',
          orderDate: NOW, expectedDeliveryDate: null, totalAmount: '1250.00', contactId: 'ct1',
        },
      ],
    });
    renderPage(<OrdersPage />, 'GBP');
    expect(rowFor('SO-GBP-1').getByText('£1,250.00')).toBeTruthy();
  });
});

describe('quotes list row currency (#5402)', () => {
  it('renders each row in metadata.currency, falling back to the workspace currency', () => {
    registry.byUrl['/api/tenant/quotes'] = ok({
      quotes: [
        {
          id: 'q1', quoteNumber: 'QT-EUR-1', title: 'EU quote', status: 'sent',
          subtotal: '200.00', totalAmount: '200.00', contactId: 'ct1', expiresAt: null,
          createdAt: NOW, metadata: { currency: 'EUR' },
        },
        {
          id: 'q2', quoteNumber: 'QT-USD-1', title: 'US quote', status: 'draft',
          subtotal: '50.00', totalAmount: '50.00', contactId: 'ct1', expiresAt: null,
          createdAt: NOW, metadata: null,
        },
      ],
    });
    renderPage(<QuotesPage />, 'USD');
    expect(rowFor('QT-EUR-1').getByText('€200.00')).toBeTruthy();
    expect(rowFor('QT-USD-1').getByText('$50.00')).toBeTruthy();
  });
});

describe('the Amount cell is wired to the currency-aware formatter (#5402)', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('invoices: row currency with workspace fallback, no literal $ toFixed', () => {
    const src = read('app/tenant/invoices/page.tsx');
    expect(src).toContain('formatMoney(invoice.totalAmount, invoice.currency ?? workspaceCurrency)');
    expect(src).not.toMatch(/\$\{parseFloat\(invoice\.totalAmount\)/);
  });

  it('orders: workspace currency, no literal $ toFixed', () => {
    const src = read('app/tenant/orders/page.tsx');
    expect(src).toContain('formatMoney(order.totalAmount, workspaceCurrency)');
    expect(src).not.toMatch(/\$\{parseFloat\(order\.totalAmount\)/);
  });

  it('quotes: metadata currency via the shared helper, no literal $ toFixed', () => {
    const src = read('app/tenant/quotes/page.tsx');
    expect(src).toContain(
      'formatMoney(quote.totalAmount || \'0\', quoteCurrencyFromMetadata(quote.metadata, workspaceCurrency))',
    );
    expect(src).not.toMatch(/\$\{parseFloat\(quote\.totalAmount/);
  });
});
