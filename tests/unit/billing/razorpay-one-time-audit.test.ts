/**
 * finder3 #8 — a Razorpay order is a one-time payment for one period.
 *
 * - The webhook reads tenant, plan and interval from the ORDER (looked up by id), never from
 *   the payment's notes, and refuses a payment that does not match the order.
 * - A payment buys one month (or year); paying early for the same plan extends from the end
 *   of the paid period.
 * - The order route accepts the app's plan ids and refuses a tenant Stripe is billing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  tenant: null as Record<string, unknown> | null,
  createOrder: vi.fn(),
}));

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <H>(h: H): H => h }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined), tenantMeta: () => ({}) }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'user-1', tenantId: '11111111-1111-4111-8111-111111111111', isAdmin: true, permissions: {} })),
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/lib/db', () => {
  const chain: Record<string, unknown> = {};
  for (const k of ['select', 'from', 'where']) chain[k] = () => chain;
  chain['limit'] = async () => (m.tenant ? [m.tenant] : []);
  return { withTenantDb: async (_t: string, _u: string, fn: (db: unknown) => unknown) => fn(chain) };
});
vi.mock('@/lib/razorpay', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/razorpay')>(),
  isRazorpayConfigured: () => true,
  createOrder: (...a: unknown[]) => m.createOrder(...a),
}));

import { POST } from '@/app/api/tenant/billing/razorpay/route';
import { RazorpayApiError, type RazorpayOrder } from '@/lib/razorpay';
import { periodEnd, periodStart, resolveOneTimePurchase } from '@/lib/billing/razorpay-one-time';

const TENANT = '11111111-1111-4111-8111-111111111111';

const order = (notes: Record<string, string>, over: Partial<RazorpayOrder> = {}): RazorpayOrder => ({
  id: 'order_1', entity: 'order', amount: 299900, amount_paid: 299900, amount_due: 0,
  currency: 'INR', receipt: 'r', status: 'paid', notes, created_at: 0, ...over,
});
const payment = (over: Record<string, unknown> = {}) => ({ id: 'pay_1', order_id: 'order_1', amount: 299900, currency: 'INR', ...over });
const goodNotes = { tenant_id: TENANT, plan_id: 'growth', interval: 'month' };

describe('resolveOneTimePurchase reads the order, not the payment', () => {
  it('a payment without notes resolves to the order\'s tenant, plan and interval', async () => {
    const getOrder = vi.fn(async () => order(goodNotes));
    const r = await resolveOneTimePurchase(payment(), { getOrder });
    expect(getOrder).toHaveBeenCalledWith('order_1');
    expect(r).toEqual({ ok: true, purchase: { tenantId: TENANT, planId: 'pro', interval: 'month', orderId: 'order_1', paymentId: 'pay_1' } });
  });

  it('payment notes cannot choose the plan or the tenant', async () => {
    const getOrder = async () => order(goodNotes);
    const r = await resolveOneTimePurchase(payment({ notes: { plan_id: 'scale' } }), { getOrder });
    expect(r.ok && r.purchase.planId).toBe('pro');
    const other = await resolveOneTimePurchase(
      payment({ notes: { tenant_id: '22222222-2222-4222-8222-222222222222' } }), { getOrder });
    expect(other).toMatchObject({ ok: false, reason: 'tenant_mismatch' });
  });

  it.each([
    ['no order id', payment({ order_id: null }), goodNotes, 'no_order'],
    ['a non-uuid tenant', payment(), { ...goodNotes, tenant_id: 'acme' }, 'bad_tenant'],
    ['no plan', payment(), { tenant_id: TENANT, interval: 'month' }, 'unknown_plan'],
    ['an unknown interval', payment(), { ...goodNotes, interval: 'week' }, 'unknown_plan'],
    ['another amount', payment({ amount: 100 }), goodNotes, 'amount_mismatch'],
    ['another currency', payment({ currency: 'USD' }), goodNotes, 'amount_mismatch'],
  ])('refuses %s', async (_label, p, notes, reason) => {
    const r = await resolveOneTimePurchase(p, { getOrder: async () => order(notes) });
    expect(r).toMatchObject({ ok: false, reason });
  });

  it('an order Razorpay does not have is a refusal; an outage throws so Razorpay retries', async () => {
    const missing = await resolveOneTimePurchase(payment(), {
      getOrder: async () => { throw new RazorpayApiError('not found', 'BAD_REQUEST_ERROR', 400); },
    });
    expect(missing).toMatchObject({ ok: false, reason: 'order_not_found' });
    await expect(resolveOneTimePurchase(payment(), {
      getOrder: async () => { throw new RazorpayApiError('down', 'SERVER_ERROR', 502); },
    })).rejects.toThrow('down');
  });
});

describe('one payment buys one period', () => {
  const now = new Date('2027-01-31T10:00:00Z');

  it('a month is a calendar month, clamped at month end; a year is twelve', () => {
    expect(periodEnd(new Date('2027-01-15T10:00:00Z'), 'month').toISOString()).toBe('2027-02-15T10:00:00.000Z');
    expect(periodEnd(now, 'month').getUTCDate()).toBe(28);
    expect(periodEnd(now, 'year').getUTCFullYear()).toBe(2028);
  });

  it('paying early for the same plan starts at the end of the paid period', () => {
    const end = new Date('2027-02-10T00:00:00Z');
    const row = { metadata: { provider: 'razorpay', plan_id: 'pro' }, currentPeriodEnd: end };
    expect(periodStart(row, 'pro', now)).toEqual(end);
  });

  it('a lapsed period, another plan, or a non-Razorpay row starts now', () => {
    const past = { metadata: { provider: 'razorpay', plan_id: 'pro' }, currentPeriodEnd: new Date('2027-01-01T00:00:00Z') };
    const future = new Date('2027-02-10T00:00:00Z');
    expect(periodStart(past, 'pro', now)).toEqual(now);
    expect(periodStart({ metadata: { provider: 'razorpay', plan_id: 'starter' }, currentPeriodEnd: future }, 'pro', now)).toEqual(now);
    expect(periodStart({ metadata: {}, currentPeriodEnd: future }, 'pro', now)).toEqual(now);
    expect(periodStart(undefined, 'pro', now)).toEqual(now);
  });
});

describe('POST /api/tenant/billing/razorpay', () => {
  const post = (body: unknown) => POST(new NextRequest('http://localhost/api/tenant/billing/razorpay', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));

  beforeEach(() => {
    vi.clearAllMocks();
    m.tenant = { billingType: 'trial', stripeSubscriptionId: null };
    m.createOrder.mockImplementation(async (amount: number, currency: string) => ({ id: 'order_1', amount, currency }));
  });

  it('prices the app\'s plan id ("pro") and says the order is one-time', async () => {
    const res = await post({ plan: 'pro', interval: 'month' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ orderId: 'order_1', amount: 299900, oneTime: true, interval: 'month' });
    const [amount, currency, , notes] = m.createOrder.mock.calls[0]!;
    expect([amount, currency]).toEqual([299900, 'INR']);
    expect(notes).toMatchObject({ tenant_id: TENANT, plan_id: 'growth', interval: 'month' });
  });

  it('refuses a tenant Stripe is billing', async () => {
    m.tenant = { billingType: 'stripe', stripeSubscriptionId: 'sub_1' };
    const res = await post({ plan: 'pro', interval: 'month' });
    expect(res.status).toBe(409);
    expect(m.createOrder).not.toHaveBeenCalled();
  });
});
