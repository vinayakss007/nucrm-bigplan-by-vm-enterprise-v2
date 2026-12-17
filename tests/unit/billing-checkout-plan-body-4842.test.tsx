// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4842 — the billing page's Upgrade button posted `{ plan_id }`, but
 * `POST /api/tenant/billing/checkout` validates `{ plan }` against the
 * canonical slug enum, so every click 400'd before a Stripe session was
 * created. Pin the body the page actually sends.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

type QueryResult = { data?: unknown; error: Error | null; isLoading: boolean; refetch: ReturnType<typeof vi.fn> };
type Call = { url: string; init?: RequestInit };

const h = vi.hoisted(() => ({ calls: [] as Call[] }));
const registry = vi.hoisted(() => ({ byUrl: {} as Record<string, QueryResult> }));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    registry.byUrl[url] ?? { data: undefined, error: null, isLoading: false, refetch: vi.fn() },
}));
vi.mock('@/lib/fetch-json', () => ({
  fetchJsonSafe: (url: string, init?: RequestInit) => {
    h.calls.push({ url, init });
    return Promise.resolve({ status: 'error', statusCode: 400, message: 'refused' });
  },
}));
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

import BillingPage from '@/app/tenant/settings/billing/page';

const WORKSPACE = '/api/tenant/workspace';
const PLANS = '/api/tenant/plans';
const read = (data: unknown): QueryResult => ({ data, error: null, isLoading: false, refetch: vi.fn() });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  h.calls = [];
  registry.byUrl = {
    [WORKSPACE]: read({ data: { plan_id: 'starter', status: 'active', current_contacts: 10, current_users: 2 } }),
    [PLANS]: read({
      data: [
        { id: 'starter', name: 'Starter', price_monthly: 29, max_contacts: 1000, max_users: 5 },
        { id: 'pro', name: 'Pro', price_monthly: 79, max_contacts: 5000, max_users: 10 },
      ],
    }),
  };
});

describe('billing checkout request body (#4842)', () => {
  it('posts the plan slug under `plan`, the key checkoutSchema validates', async () => {
    render(<BillingPage />, { wrapper });

    fireEvent.click(screen.getByRole('button', { name: /upgrade to pro/i }));

    await waitFor(() => expect(h.calls).toHaveLength(1));
    expect(h.calls[0]!.url).toBe('/api/tenant/billing/checkout');
    expect(JSON.parse(String(h.calls[0]!.init?.body))).toEqual({ plan: 'pro' });
  });
});
