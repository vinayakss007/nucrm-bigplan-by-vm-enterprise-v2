/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Module add-on purchases through the Stripe webhook.
 *
 * Before: an add-on checkout (metadata.type = 'module_addon', inline price) went through plan
 * resolution, failed closed and set the tenant to past_due while recording no purchase; a
 * cancelled add-on subscription downgraded the whole tenant to free. Now add-on events write the
 * entitlement ledger in billing_events and leave the tenant row alone. Plan events are unchanged.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => {
  const tenantTable = { id: 'tenants.id', stripeCustomerId: 'tenants.stripe_customer_id', status: 'tenants.status' };
  const webhookEventsTable = { id: 'we.id', provider: 'we.provider', eventId: 'we.event_id', status: 'we.status', createdAt: 'we.created_at', processedAt: 'we.processed_at' };
  const billingEventsTable = { id: 'be.id', tenantId: 'be.tenant_id', eventType: 'be.event_type', stripeSubscriptionId: 'be.sub', metadata: 'be.metadata', createdAt: 'be.created_at' };
  const subscriptionsTable = { stripeSubscriptionId: 'subs.sub' };
  const tenantUpdates: Array<Record<string, unknown>> = [];
  const ledgerInserts: Array<Record<string, unknown>> = [];
  const state = { ledger: [] as Array<Record<string, unknown>> };
  const chain = () => {
    const c: Record<string, unknown> = {};
    for (const k of ['from', 'where', 'orderBy']) c[k] = () => c;
    c['limit'] = async () => state.ledger;
    return c;
  };
  const db: Record<string, unknown> = {
    execute: vi.fn().mockResolvedValue({ rows: [] }),
    select: () => chain(),
    insert: vi.fn((table: unknown) => ({
      values: (v: Record<string, unknown>) => {
        if (table === billingEventsTable) { ledgerInserts.push(v); return Promise.resolve(); }
        return { onConflictDoNothing: () => ({ returning: async () => [{ id: 'webhook-event-1' }] }) };
      },
    })),
    delete: vi.fn(() => ({ where: async () => ({ rowCount: 1 }) })),
    update: vi.fn((table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          if (table === tenantTable) tenantUpdates.push(values);
          return Promise.resolve({ rowCount: 1 });
        },
      }),
    })),
    query: { tenants: { findFirst: vi.fn(async () => ({ id: 'x', status: 'active' })) } },
  };
  db['transaction'] = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db));
  return { db, tenantTable, webhookEventsTable, billingEventsTable, subscriptionsTable, tenantUpdates, ledgerInserts, state };
});

vi.mock('@/drizzle/db', () => ({ db: m.db }));
vi.mock('@/drizzle/schema', () => ({
  tenants: m.tenantTable,
  webhookEvents: m.webhookEventsTable,
  billingEvents: m.billingEventsTable,
  subscriptions: m.subscriptionsTable,
}));
vi.mock('drizzle-orm', async (importOriginal) => ({
  ...await importOriginal<typeof import('drizzle-orm')>(),
  eq: vi.fn((a: unknown, b: unknown) => ({ eq: [a, b] })),
  and: vi.fn((...c: unknown[]) => ({ and: c })),
  lt: vi.fn((a: unknown, b: unknown) => ({ lt: [a, b] })),
  inArray: vi.fn((a: unknown, b: unknown) => ({ inArray: [a, b] })),
  desc: vi.fn((a: unknown) => ({ desc: a })),
}));
vi.mock('@/lib/stripe', () => ({
  isStripeConfigured: () => true,
  verifyWebhookSignature: async (body: string) => JSON.parse(body),
  StripeError: class StripeError extends Error {},
  getCheckoutSession: vi.fn(),
}));
vi.mock('@/lib/cache/index', () => ({
  acquireLock: vi.fn(async () => ({ acquired: true, value: 'lock' })),
  releaseLock: vi.fn(async () => undefined),
}));
vi.mock('@/lib/telegram-admin', () => ({ sendAdminTelegram: vi.fn(async () => undefined) }));
vi.mock('@/lib/webhooks', () => ({ fireWebhooks: vi.fn(async () => undefined) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));

import { POST } from '@/app/api/webhooks/stripe/route';

const TENANT = '10000000-0000-4000-8000-000000000001';
const ADDON_META = { tenant_id: TENANT, type: 'module_addon', module_id: 'lead-warming' };

function send(type: string, object: Record<string, unknown>) {
  const body = JSON.stringify({ id: `evt_${Math.random().toString(36).slice(2)}`, type, data: { object } });
  return POST({
    headers: { get: (h: string) => (h === 'stripe-signature' ? 't=1,v1=sig' : null) },
    text: async () => body,
  } as never);
}

beforeEach(() => {
  m.tenantUpdates.length = 0;
  m.ledgerInserts.length = 0;
  m.state.ledger = [];
});

describe('Stripe add-on checkout', () => {
  it('records a purchase and does not touch the tenant row', async () => {
    const res = await send('checkout.session.completed', {
      id: 'cs_addon', customer: 'cus_1', subscription: 'sub_addon', metadata: ADDON_META, amount_total: 3500,
    });
    expect(res.status).toBe(200);
    expect(m.tenantUpdates).toEqual([]);
    expect(m.ledgerInserts).toEqual([expect.objectContaining({
      tenantId: TENANT,
      eventType: 'module_addon.purchased',
      stripeSubscriptionId: 'sub_addon',
      amount: '35.00',
      metadata: expect.objectContaining({ module_id: 'lead-warming' }),
    })]);
  });

  it('is idempotent when the purchase is already recorded', async () => {
    m.state.ledger = [{ id: 'be-1' }];
    await send('checkout.session.completed', { id: 'cs_addon', subscription: 'sub_addon', metadata: ADDON_META });
    expect(m.ledgerInserts).toEqual([]);
    expect(m.tenantUpdates).toEqual([]);
  });
});

describe('Stripe add-on subscription lifecycle', () => {
  it('a deleted add-on subscription ends the entitlement and does not downgrade the tenant', async () => {
    m.state.ledger = [{ eventType: 'module_addon.purchased' }];
    const res = await send('customer.subscription.deleted', { id: 'sub_addon', status: 'canceled', metadata: ADDON_META });
    expect(res.status).toBe(200);
    expect(m.tenantUpdates).toEqual([]);
    expect(m.ledgerInserts).toEqual([expect.objectContaining({ eventType: 'module_addon.ended', stripeSubscriptionId: 'sub_addon' })]);
  });

  it('an updated add-on subscription does not move the tenant status', async () => {
    m.state.ledger = [{ eventType: 'module_addon.purchased' }];
    await send('customer.subscription.updated', { id: 'sub_addon', status: 'unpaid', metadata: ADDON_META });
    expect(m.tenantUpdates).toEqual([]);
    expect(m.ledgerInserts).toEqual([expect.objectContaining({ eventType: 'module_addon.ended' })]);
  });

  it('a plan subscription deletion still downgrades the tenant to free', async () => {
    await send('customer.subscription.deleted', { id: 'sub_plan', status: 'canceled', metadata: { tenant_id: TENANT } });
    expect(m.tenantUpdates).toEqual([expect.objectContaining({ planId: 'free' })]);
    expect(m.ledgerInserts).toEqual([]);
  });
});
