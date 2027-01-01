// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5630 (part of #5402) — the contracts and subscriptions list cards still
 * printed each record's value/price with a literal `$` even though the summary
 * cards above them were already formatted in the workspace currency. These
 * tests pin the per-record card amount to formatMoney(workspaceCurrency).
 *
 * Neither entity carries a per-row currency the list reads: contracts have no
 * currency column (the contract PDF uses the workspace currency too), and the
 * subscriptions MRR/ARR summary on the same page already uses the workspace
 * currency, so the card matches it.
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

import ContractsPage from '@/app/tenant/contracts/page';
import SubscriptionsPage from '@/app/tenant/subscriptions/page';
import { WorkspaceCurrencyProvider } from '@/hooks/use-workspace-currency';

const NOW = '2026-03-04T10:00:00.000Z';
const SOON = '2026-12-31';
const contactRows = {
  data: [{ id: 'ct1', first_name: 'Kestrel', last_name: 'Vane', email: 'kestrel@example.test' }],
  total: 1,
  offset: 0,
  limit: 200,
};
const ok = (data: unknown) => ({ data, error: null, isLoading: false, refetch: vi.fn() });

const tree = (node: ReactNode, currency: string) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <WorkspaceCurrencyProvider currency={currency}>{node}</WorkspaceCurrencyProvider>
  </QueryClientProvider>
);
const renderPage = (node: ReactNode, currency: string) => {
  cleanup();
  return render(tree(node, currency));
};

/** Scope to the record card (<Link class="admin-card">) carrying the title. */
const cardFor = (title: string) => {
  const heading = screen.getByText(title);
  const card = heading.closest('a');
  if (!card) throw new Error(`no card link found for ${title}`);
  return within(card);
};

beforeEach(() => {
  registry.byUrl = { '/api/tenant/contacts': ok(contactRows) };
  vi.clearAllMocks();
});
afterEach(() => cleanup());

describe('contracts list card currency (#5630)', () => {
  it('formats the contract value in the workspace currency, not a literal $', () => {
    registry.byUrl['/api/tenant/contracts'] = ok({
      contracts: [
        {
          id: 'c1', title: 'GBP MSA', contractNumber: 'MSA-GBP', contractType: 'msa',
          status: 'active', startDate: NOW, endDate: SOON, totalValue: '60000.00',
          contactId: 'ct1',
        },
      ],
    });
    renderPage(<ContractsPage />, 'GBP');
    expect(cardFor('GBP MSA').getByText('£60,000.00')).toBeTruthy();
  });
});

describe('subscriptions list card currency (#5630)', () => {
  it('formats the subscription price in the workspace currency, matching MRR', () => {
    registry.byUrl['/api/tenant/subscriptions'] = ok({
      data: [
        {
          id: 's1', name: 'EUR Plan', planName: 'Pro', status: 'active', startDate: NOW,
          currentPeriodEnd: null, amount: '129.00', billingFrequency: 'monthly', autoRenew: true,
        },
      ],
    });
    renderPage(<SubscriptionsPage />, 'EUR');
    expect(cardFor('EUR Plan').getByText('€129.00')).toBeTruthy();
  });
});

describe('the card amounts are wired to formatMoney (#5630)', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('contracts card uses the workspace currency and no literal $ toFixed', () => {
    const src = read('app/tenant/contracts/page.tsx');
    expect(src).toContain('{formatMoney(contract.totalValue, workspaceCurrency)}');
    expect(src).not.toMatch(/\$\{parseFloat\(contract\.totalValue\)/);
  });

  it('subscriptions card uses the workspace currency and no literal $ toFixed', () => {
    const src = read('app/tenant/subscriptions/page.tsx');
    expect(src).toContain('{formatMoney(sub.amount, workspaceCurrency)}');
    expect(src).not.toMatch(/\$\{parseFloat\(sub\.amount\)/);
  });
});
