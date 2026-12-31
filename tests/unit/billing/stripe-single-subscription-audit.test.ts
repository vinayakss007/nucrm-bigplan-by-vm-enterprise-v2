/**
 * finder3 #2 — a paying tenant's plan change re-prices its one Stripe subscription.
 *
 * Before: `POST /api/tenant/billing/checkout` always opened a new `mode: 'subscription'`
 * Checkout Session, so a Starter subscriber who clicked "Upgrade to Pro" paid for both every
 * month. Now:
 *   - a live subscription is updated in place (new price, `create_prorations`, idempotency key)
 *     and no checkout is created;
 *   - the same price answers 409, an `incomplete` subscription answers 409;
 *   - no subscription, or one Stripe says has ended / does not exist, still goes to Checkout.
 * Plus the pure helpers: the operator-suspension guard and the duplicate-subscription report.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  tenant: null as Record<string, unknown> | null,
  getSubscription: vi.fn(),
  updateSubscription: vi.fn(),
  createCheckoutSession: vi.fn(),
}));

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <H>(h: H): H => h }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined), tenantMeta: () => ({}) }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'user-1', tenantId: 'tenant-1', isAdmin: true, permissions: {} })),
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/drizzle/db', () => ({
  db: { query: { tenants: { findFirst: vi.fn(async () => m.tenant) } } },
}));
vi.mock('@/lib/stripe', async () => {
  class StripeError extends Error {
    constructor(message: string, public code?: string, public statusCode?: number) { super(message); }
  }
  return {
    StripeError,
    isStripeConfigured: () => true,
    getPriceId: (plan: string, interval: string) => `price_${plan}_${interval}`,
    getSubscription: (...a: unknown[]) => m.getSubscription(...a),
    updateSubscription: (...a: unknown[]) => m.updateSubscription(...a),
    createCheckoutSession: (...a: unknown[]) => m.createCheckoutSession(...a),
    createPortalSession: vi.fn(),
  };
});

process.env.STRIPE_PRICE_STARTER_MONTHLY = 'price_starter_month';
process.env.STRIPE_PRICE_PRO_MONTHLY = 'price_pro_month';

import { POST } from '@/app/api/tenant/billing/checkout/route';
import { StripeError } from '@/lib/stripe';
import { billingStatusUpdate, isOperatorHeld } from '@/lib/billing/tenant-status-guard';
import { findLiveSubscription } from '@/lib/billing/stripe-plan-change';
import {
  duplicatePlanSubscriptions,
  formatReport,
  listCustomerSubscriptions,
} from '../../../scripts/report-duplicate-stripe-subscriptions';

const post = (body: unknown) =>
  POST(new NextRequest('http://localhost/api/tenant/billing/checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));

const liveStarter = (status = 'active') => ({
  id: 'sub_starter',
  status,
  items: { data: [{ id: 'si_1', price: { id: 'price_starter_month' } }] },
});

beforeEach(() => {
  vi.clearAllMocks();
  m.tenant = { id: 'tenant-1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_starter', billingEmail: null, name: 'Acme' };
  m.createCheckoutSession.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' });
  m.updateSubscription.mockImplementation(async (id: string) => ({ id, status: 'active' }));
});

describe('POST /api/tenant/billing/checkout with a live subscription', () => {
  it('re-prices the existing subscription, prorated, and opens no checkout', async () => {
    m.getSubscription.mockResolvedValue(liveStarter());

    const res = await post({ plan: 'pro' });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ url: null, changed: true, plan: 'pro', interval: 'month' });
    expect(m.createCheckoutSession).not.toHaveBeenCalled();
    expect(m.updateSubscription).toHaveBeenCalledTimes(1);
    const [id, params] = m.updateSubscription.mock.calls[0]!;
    expect(id).toBe('sub_starter');
    expect(params).toMatchObject({
      priceId: 'price_pro_month',
      prorationBehavior: 'create_prorations',
      metadata: { tenant_id: 'tenant-1', plan_id: 'pro', interval: 'month' },
    });
    expect(typeof params.idempotencyKey).toBe('string');
  });

  it('a retry of the same change sends the same idempotency key', async () => {
    m.getSubscription.mockResolvedValue(liveStarter());
    await post({ plan: 'pro' });
    await post({ plan: 'pro' });
    const keys = m.updateSubscription.mock.calls.map((c) => (c[1] as { idempotencyKey: string }).idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it.each(['trialing', 'past_due', 'unpaid'])('a %s subscription is also re-priced, not duplicated', async (status) => {
    m.getSubscription.mockResolvedValue(liveStarter(status));
    const res = await post({ plan: 'pro' });
    expect(res.status).toBe(200);
    expect(m.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('the plan the subscription is already on answers 409', async () => {
    m.getSubscription.mockResolvedValue(liveStarter());
    const res = await post({ plan: 'starter' });
    expect(res.status).toBe(409);
    expect(m.updateSubscription).not.toHaveBeenCalled();
    expect(m.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('a subscription still waiting for its first payment answers 409, not a second checkout', async () => {
    m.getSubscription.mockResolvedValue(liveStarter('incomplete'));
    const res = await post({ plan: 'pro' });
    expect(res.status).toBe(409);
    expect(m.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('a Stripe outage while reading the subscription opens no checkout', async () => {
    m.getSubscription.mockRejectedValue(new StripeError('boom', 'api_error', 500));
    const res = await post({ plan: 'pro' });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(m.createCheckoutSession).not.toHaveBeenCalled();
  });
});

describe('POST /api/tenant/billing/checkout without a live subscription', () => {
  it('no subscription on record goes to Checkout', async () => {
    m.tenant = { ...m.tenant, stripeSubscriptionId: null };
    const res = await post({ plan: 'pro' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ url: 'https://checkout.stripe.test/cs_1' });
    expect(m.getSubscription).not.toHaveBeenCalled();
    expect(m.updateSubscription).not.toHaveBeenCalled();
  });

  it('with no subscription on record the Stripe client is not touched at all', async () => {
    // tests/integration/api-routes-billing.test.ts mocks @/lib/stripe without
    // getSubscription; reading that binding on the "none" path answered 500.
    const deps = { get getSubscription(): never { throw new Error('Stripe client read'); } };
    await expect(findLiveSubscription(null, deps)).resolves.toEqual({ kind: 'none' });
    await expect(findLiveSubscription('', deps)).resolves.toEqual({ kind: 'none' });
  });

  it.each(['canceled', 'incomplete_expired'])('a %s subscription goes to Checkout', async (status) => {
    m.getSubscription.mockResolvedValue(liveStarter(status));
    const res = await post({ plan: 'pro' });
    expect(res.status).toBe(200);
    expect(m.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(m.updateSubscription).not.toHaveBeenCalled();
  });

  it('a subscription Stripe no longer has (404) goes to Checkout', async () => {
    m.getSubscription.mockRejectedValue(new StripeError('No such subscription', 'resource_missing', 404));
    const res = await post({ plan: 'pro' });
    expect(res.status).toBe(200);
    expect(m.createCheckoutSession).toHaveBeenCalledTimes(1);
  });
});

describe('billing events and an operator suspension', () => {
  it('a suspended or deleted workspace is held', () => {
    expect(isOperatorHeld({ status: 'suspended' })).toBe(true);
    expect(isOperatorHeld({ status: 'active', deletedAt: new Date() })).toBe(true);
    expect(isOperatorHeld({ status: 'past_due' })).toBe(false);
    expect(isOperatorHeld(null)).toBe(false);
  });

  it('no billing status reaches a held workspace; cancelled is not re-activated', () => {
    for (const proposed of ['active', 'past_due', 'cancelled']) {
      expect(billingStatusUpdate({ status: 'suspended' }, proposed)).toBeUndefined();
    }
    expect(billingStatusUpdate({ status: 'cancelled' }, 'active')).toBeUndefined();
    expect(billingStatusUpdate({ status: 'cancelled' }, 'past_due')).toBe('past_due');
    expect(billingStatusUpdate({ status: 'past_due' }, 'active')).toBe('active');
  });
});

describe('scripts/report-duplicate-stripe-subscriptions.ts', () => {
  const planOf = (p: string) => ({ price_starter: 'starter', price_pro: 'pro' } as Record<string, string>)[p] ?? null;
  const tenant = { tenantId: 't1', name: 'Acme', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_pro' };

  it('lists a tenant billed for two plan subscriptions and marks the current one', () => {
    const found = duplicatePlanSubscriptions(tenant, [
      { id: 'sub_starter', status: 'active', priceIds: ['price_starter'], created: 1_700_000_000 },
      { id: 'sub_pro', status: 'active', priceIds: ['price_pro'], created: 1_700_100_000 },
      { id: 'sub_old', status: 'canceled', priceIds: ['price_starter'], created: 1_600_000_000 },
      { id: 'sub_addon', status: 'active', priceIds: ['price_not_a_plan'], created: 1_700_000_000 },
    ], planOf);

    expect(found?.subscriptions.map((s) => [s.id, s.current])).toEqual([['sub_starter', false], ['sub_pro', true]]);
    const text = formatReport('db', 1, found ? [found] : []);
    expect(text).toContain('CURRENT sub_pro');
    expect(text).toContain('cancel? sub_starter');
  });

  it('one billable plan subscription is not a duplicate', () => {
    expect(duplicatePlanSubscriptions(tenant, [
      { id: 'sub_pro', status: 'active', priceIds: ['price_pro'], created: null },
      { id: 'sub_starter', status: 'incomplete_expired', priceIds: ['price_starter'], created: null },
    ], planOf)).toBeNull();
  });

  it('only issues GET list requests, following pagination', async () => {
    const endpoints: string[] = [];
    const pages = [
      { data: [{ id: 'sub_a', status: 'active', items: { data: [{ price: { id: 'price_pro' } }] } }], has_more: true },
      { data: [{ id: 'sub_b', status: 'canceled', items: { data: [] } }], has_more: false },
    ];
    const subs = await listCustomerSubscriptions('cus_1', async <T,>(endpoint: string) => {
      endpoints.push(endpoint);
      return pages[endpoints.length - 1] as T;
    });
    expect(subs.map((s) => s.id)).toEqual(['sub_a', 'sub_b']);
    expect(endpoints[0]).toMatch(/^\/subscriptions\?customer=cus_1&status=all&limit=100$/);
    expect(endpoints[1]).toContain('starting_after=sub_a');
  });
});
