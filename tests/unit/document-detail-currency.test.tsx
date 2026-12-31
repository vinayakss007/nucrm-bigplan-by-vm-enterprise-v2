// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The order, quote and invoice detail pages printed a literal `$` before every
 * amount (`$${parseFloat(v).toFixed(2)}`), whatever currency the document was
 * in. #5395 fixed the HTML/PDF views, not these screens.
 *
 * Pins: a quote renders in the currency GET /api/tenant/quotes/[id] sends; an
 * invoice in its own `currency`; an order (no currency column) in the
 * workspace currency; with none of those, USD as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

type QueryResult = { data?: unknown; error: Error | null; isLoading: boolean; refetch: ReturnType<typeof vi.fn> };
const registry = vi.hoisted(() => ({ byUrl: {} as Record<string, QueryResult> }));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    registry.byUrl[url] ?? { data: undefined, error: null, isLoading: false, refetch: vi.fn() },
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmThen: (_m: string, fn: () => unknown) => fn(), ConfirmDialog: () => null }));
vi.mock('@/components/ui/prompt-dialog', () => ({ PromptDialog: () => null }));
vi.mock('@/components/tenant/invoices/recurring-panel', () => ({ RecurringPanel: () => null }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'doc-7' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/tenant/orders',
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: ReactNode }) => <a>{children}</a> }));

import OrderDetailPage from '@/app/tenant/orders/[id]/page';
import QuoteDetailPage from '@/app/tenant/quotes/[id]/page';
import InvoiceDetailPage from '@/app/tenant/invoices/[id]/page';
import { WorkspaceCurrencyProvider } from '@/hooks/use-workspace-currency';

// The pages use useQueryClient for their writes; the reads come from the mocked useApiQuery.
const render = (ui: ReactNode) => rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

const ok = (data: unknown): QueryResult => ({ data, error: null, isLoading: false, refetch: vi.fn() });

const orderRecord = {
  id: 'doc-7', orderNumber: 'ORD-1042', title: 'Pallet scanner replenishment', status: 'processing',
  orderDate: '2026-09-20T00:00:00Z', subtotal: '4200.00', discountAmount: '200.00', taxAmount: '340.00',
  shippingAmount: '50.00', totalAmount: '4390.00', contactId: null, companyId: null, createdAt: '2026-09-20T00:00:00Z',
};
const quoteRecord = {
  id: 'doc-7', title: 'Dock scanner rollout', quoteNumber: 'Q-2041', status: 'sent', subtotal: '18000.00',
  discount: '500.00', tax: '1400.00', totalAmount: '18900.00', contactId: null, dealId: null, createdAt: '2026-10-01T00:00:00Z',
};
const invoiceRecord = {
  id: 'doc-7', invoiceNumber: 'INV-0042', title: 'Rollout', status: 'sent', subtotal: '1000.00',
  discountAmount: '0', taxAmount: '200.00', totalAmount: '1200.00', amountPaid: '0', balanceDue: '1200.00',
  currency: 'EUR', issueDate: '2026-10-01', dueDate: '2026-10-31', contactId: null, companyId: null, createdAt: '2026-10-01T00:00:00Z',
};

beforeEach(() => { registry.byUrl = {}; });
afterEach(() => cleanup());

describe('document detail pages show the document currency', () => {
  it('a quote renders in the currency the quote API sends', () => {
    registry.byUrl['/api/tenant/quotes/doc-7'] = ok({ data: quoteRecord, currency: 'GBP' });
    render(<QuoteDetailPage />);
    expect(screen.getAllByText('£18,900.00').length).toBeGreaterThan(0);
    expect(screen.queryByText(/\$18/)).toBeNull();
  });

  it('an order renders in the workspace currency', () => {
    registry.byUrl['/api/tenant/orders/doc-7'] = ok({ data: orderRecord });
    render(<WorkspaceCurrencyProvider currency="EUR"><OrderDetailPage /></WorkspaceCurrencyProvider>);
    expect(screen.getAllByText('€4,390.00').length).toBeGreaterThan(0);
    expect(screen.queryByText(/\$4/)).toBeNull();
  });

  it('an invoice renders in its own currency', () => {
    registry.byUrl['/api/tenant/invoices/doc-7'] = ok({ data: invoiceRecord });
    render(<InvoiceDetailPage />);
    expect(screen.getAllByText('€1,200.00').length).toBeGreaterThan(0);
  });

  it('with no currency anywhere, it is still USD', () => {
    registry.byUrl['/api/tenant/orders/doc-7'] = ok({ data: orderRecord });
    render(<OrderDetailPage />);
    expect(screen.getAllByText('$4,390.00').length).toBeGreaterThan(0);
  });
});
