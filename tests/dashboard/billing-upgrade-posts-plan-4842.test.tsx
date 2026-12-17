// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4842 — the Upgrade button posted `{ plan_id }` while
 * POST /api/tenant/billing/checkout validates `{ plan }`, so every click was
 * refused with a 400 before `createCheckoutSession` was reached. This pins the
 * wire body the page actually sends, not the source text.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) => ({
    data: String(url).includes('workspace')
      ? { data: { plan_id: 'starter', status: 'active', stripe_customer_id: 'cus_1', current_contacts: 1, current_users: 1 } }
      : { data: [{ id: 'pro', name: 'Pro', price_monthly: 49, max_contacts: 5000, max_users: 20 }] },
    error: null,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import BillingPage from '@/app/tenant/settings/billing/page';

describe('#4842: the upgrade button posts the field the checkout route validates', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    // An error response keeps the assertion on the request and avoids the
    // Stripe redirect (`window.location.href`), which jsdom cannot follow.
    fetchMock = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'not configured' }) }) as Response);
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends { plan } — never { plan_id } — to /api/tenant/billing/checkout', async () => {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    render(<BillingPage />, { wrapper });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeTruthy());
    screen.getByRole('button', { name: 'Upgrade to Pro' }).click();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/tenant/billing/checkout');
    expect(JSON.parse(String(init.body))).toEqual({ plan: 'pro' });
  });
});
