// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5395/#5402 made invoices, quotes, offers and contract PDFs use the workspace
 * currency, but the CRM pages (deals kanban and table, deal/lead/contact/company
 * detail, forecast, analytics, reports, dashboard widgets) still formatted every
 * amount through lib/utils formatCurrency, which hard-coded USD.
 *
 * Pins: formatCurrency takes a currency (USD stays the default, which is right
 * for NuCRM's own plan billing); a dashboard widget renders in the workspace
 * currency the tenant layout provides; outside that provider it is USD.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import { formatCurrency } from '@/lib/utils';

vi.mock('next/link', () => ({ default: ({ children }: { children: ReactNode }) => <a>{children}</a> }));

import StatsRevenueWidget from '@/components/tenant/dashboard/widgets/stats-revenue-widget';
import StatsPipelineWidget from '@/components/tenant/dashboard/widgets/stats-pipeline-widget';
import { WorkspaceCurrencyProvider } from '@/hooks/use-workspace-currency';

afterEach(() => cleanup());

// What app/tenant/layout.tsx mounts, with the currency it read on the server.
const inWorkspace = (currency: string, ui: ReactNode) =>
  render(<WorkspaceCurrencyProvider currency={currency}>{ui}</WorkspaceCurrencyProvider>);

describe('formatCurrency', () => {
  it('formats in the currency it is given', () => {
    expect(formatCurrency(1500, 'EUR')).toBe('€1,500');
    expect(formatCurrency('2500', 'GBP')).toBe('£2,500');
  });
  it('defaults to USD (plan billing) and falls back to USD for an unknown code', () => {
    expect(formatCurrency(1500)).toBe('$1,500');
    expect(formatCurrency(1500, 'XYZ')).toBe('$1,500');
    expect(formatCurrency(NaN, 'EUR')).toBe('€0');
  });
});

describe('CRM widgets use the workspace currency', () => {
  it('a EUR workspace sees euros on the revenue and pipeline cards', () => {
    inWorkspace('EUR', <>
      <StatsRevenueWidget data={{ wonThisMonth: 1200 }} />
      <StatsPipelineWidget data={{ total: 9800, openDealsCount: 3 }} />
    </>);
    expect(screen.getByText('€1,200')).toBeTruthy();
    expect(screen.getByText('€9,800')).toBeTruthy();
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it('outside the tenant shell, or with an unknown code, it is USD', () => {
    render(<StatsRevenueWidget data={{ wonThisMonth: 1200 }} />);
    expect(screen.getByText('$1,200')).toBeTruthy();
    cleanup();
    inWorkspace('XYZ', <StatsRevenueWidget data={{ wonThisMonth: 1200 }} />);
    expect(screen.getByText('$1,200')).toBeTruthy();
  });
});
