// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Razorpay checkout in the billing UI.
 *
 * `POST /api/tenant/billing/razorpay` existed with no caller. The plan card now
 * creates the order and opens Razorpay's hosted checkout; the webhook (not the
 * browser callback) is what activates the plan, so the page only refreshes its
 * own read on success. A refused order surfaces the server message.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import toast from 'react-hot-toast';

const state = vi.hoisted(() => ({
  refetchWorkspace: vi.fn(),
  workspace: { plan_id: 'free', status: 'active', current_contacts: 1, current_users: 1 } as Record<string, unknown>,
  plans: [{ id: 'starter', name: 'Starter', price_monthly: 1499, max_contacts: 1000, max_users: 5 }],
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) => {
    if (url === '/api/tenant/workspace') return { data: { data: state.workspace }, isLoading: false, error: null, refetch: state.refetchWorkspace };
    if (url === '/api/tenant/plans') return { data: { data: state.plans }, isLoading: false, error: null, refetch: vi.fn() };
    if (url === '/api/tenant/me') return { data: { is_admin: true }, isLoading: false, error: null, refetch: vi.fn() };
    return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
  },
}));
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn() },
}));

import BillingPage from '@/app/tenant/settings/billing/page';

function wrapped(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const open = vi.fn();
// A regular function, not an arrow: the page calls `new window.Razorpay(...)`.
const razorpayCtor = vi.fn(function () { return { open }; });

function orderResponse(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.workspace = { plan_id: 'free', status: 'active', current_contacts: 1, current_users: 1 };
  // Pre-set so the loader resolves without injecting a script jsdom cannot load.
  (window as unknown as { Razorpay?: unknown }).Razorpay = razorpayCtor;
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { Razorpay?: unknown }).Razorpay;
  vi.unstubAllGlobals();
});

describe('billing → Razorpay', () => {
  it('creates the order and opens checkout with it', async () => {
    vi.stubGlobal('fetch', orderResponse({ orderId: 'order_1', amount: 149900, currency: 'INR', key: 'rzp_test_1' }));
    wrapped(<BillingPage />);

    fireEvent.click(screen.getByRole('button', { name: /pay with razorpay/i }));

    await waitFor(() => expect(razorpayCtor).toHaveBeenCalledTimes(1));
    const fetchMock = vi.mocked(global.fetch);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/tenant/billing/razorpay');
    expect(JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body))).toEqual({ plan: 'starter', interval: 'month' });
    expect(razorpayCtor).toHaveBeenCalledWith(expect.objectContaining({
      key: 'rzp_test_1',
      order_id: 'order_1',
      amount: 149900,
      currency: 'INR',
      // finder3 #8: the order is a one-time payment for one month, and the modal says so.
      description: expect.stringContaining('one month (does not renew)'),
    }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('surfaces a refused order instead of opening checkout', async () => {
    vi.stubGlobal('fetch', orderResponse({ error: 'Razorpay is not configured. Contact support.' }, 503));
    wrapped(<BillingPage />);

    fireEvent.click(screen.getByRole('button', { name: /pay with razorpay/i }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Razorpay is not configured yet. Contact support.'));
    expect(razorpayCtor).not.toHaveBeenCalled();
  });
});
