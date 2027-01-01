/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * scripts/backfill-addon-purchases.ts + lib/billing/addon-backfill.ts (#5293 blocker).
 *
 * Add-ons bought before the purchase ledger existed have a live Stripe subscription and no
 * `module_addon.purchased` row. The backfill finds them (subscription metadata, then the
 * originating Checkout Session, then the `<module> add-on` product name), writes the missing
 * row idempotently and copies the add-on metadata onto the subscription. Stripe is mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT = '10000000-0000-4000-8000-000000000001';

const s = vi.hoisted(() => ({
  tenantsById: new Map<string, { id: string; stripeSubscriptionId: string | null }>(),
  tenantsByCustomer: new Map<string, { id: string; stripeSubscriptionId: string | null }>(),
  ledger: [] as Array<{ eventType: string }>,
  tenantModule: undefined as undefined | { status: string },
  inserts: [] as Array<Record<string, unknown>>,
  contexts: [] as string[],
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    query: {
      tenants: {
        findFirst: vi.fn(async ({ where }: { where: { eq: [unknown, string] } }) => {
          const [col, value] = where.eq;
          return col === 'tenants.id' ? s.tenantsById.get(value) : s.tenantsByCustomer.get(value);
        }),
      },
    },
  },
}));
vi.mock('@/drizzle/schema', () => ({
  tenants: { id: 'tenants.id', stripeCustomerId: 'tenants.stripe_customer_id' },
  billingEvents: { tenantId: 'be.tenant', eventType: 'be.type', stripeSubscriptionId: 'be.sub', metadata: 'be.meta', createdAt: 'be.created' },
}));
vi.mock('drizzle-orm', async (importOriginal) => ({
  ...await importOriginal<typeof import('drizzle-orm')>(),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
}));
vi.mock('@/lib/db/billing-webhook-context', () => ({
  billingWebhookTenant: (raw: unknown) => (typeof raw === 'string' && /^[0-9a-f-]{36}$/.test(raw) ? raw : null),
  withBillingWebhookContext: async (tenantId: string, fn: (tx: unknown) => Promise<unknown>) => {
    s.contexts.push(tenantId);
    const chain: Record<string, unknown> = {};
    for (const k of ['from', 'where', 'orderBy']) chain[k] = () => chain;
    chain['limit'] = async () => s.ledger;
    return fn({
      select: () => chain,
      insert: () => ({ values: async (v: Record<string, unknown>) => { s.inserts.push(v); s.ledger = [{ eventType: 'module_addon.purchased' }]; } }),
      query: { tenantModules: { findFirst: async () => s.tenantModule } },
    });
  },
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import {
  addonProductName,
  applyAddonBackfill,
  identifyAddon,
  planAddonBackfill,
  type BackfillStripeClient,
  type BackfillStripeSubscription,
} from '@/lib/billing/addon-backfill';
import { BUILTIN_MODULES } from '@/lib/modules/registry';
import { formatGrandfathered, formatPlan, parseBackfillArgs, refuseWithoutStripeKey } from '../../../scripts/backfill-addon-purchases';

const leadWarming = BUILTIN_MODULES.find(m => m.id === 'lead-warming')!;

function fakeStripe(subs: BackfillStripeSubscription[], opts: {
  sessions?: Record<string, Record<string, string>>;
  products?: Record<string, string>;
} = {}) {
  const metadataWrites: Array<[string, Record<string, string>]> = [];
  const client: BackfillStripeClient = {
    listSubscriptions: vi.fn(async (after?: string) => {
      const start = after ? subs.findIndex(x => x.id === after) + 1 : 0;
      const data = subs.slice(start, start + 2);
      return { data, has_more: start + 2 < subs.length };
    }),
    checkoutSessionMetadata: vi.fn(async (id: string) => opts.sessions?.[id] ?? null),
    productName: vi.fn(async (id: string) => opts.products?.[id] ?? null),
    setSubscriptionMetadata: vi.fn(async (id: string, md: Record<string, string>) => { metadataWrites.push([id, md]); }),
  };
  return { client, metadataWrites };
}

beforeEach(() => {
  s.tenantsById = new Map([[TENANT, { id: TENANT, stripeSubscriptionId: 'sub_plan' }]]);
  s.tenantsByCustomer = new Map([['cus_1', { id: TENANT, stripeSubscriptionId: 'sub_legacy' }]]);
  s.ledger = [];
  s.tenantModule = { status: 'active' };
  s.inserts = [];
  s.contexts = [];
  process.env['STRIPE_PRICE_PRO_MONTHLY'] = 'price_pro_m';
});

describe('identifyAddon', () => {
  it('uses the subscription metadata first', async () => {
    const { client } = fakeStripe([]);
    const r = await identifyAddon({ id: 'sub_a', metadata: { type: 'module_addon', module_id: 'lead-warming', tenant_id: TENANT } }, client);
    expect(r).toEqual({ moduleId: 'lead-warming', match: 'subscription_metadata', tenantClaim: TENANT });
    expect(client.checkoutSessionMetadata).not.toHaveBeenCalled();
  });

  it('never treats a plan-catalog price as an add-on', async () => {
    const { client } = fakeStripe([]);
    const r = await identifyAddon({ id: 'sub_p', items: { data: [{ price: { id: 'price_pro_m', product: 'prod_x' } }] } }, client);
    expect(r).toEqual({ plan: 'pro' });
  });

  it('falls back to the Checkout Session metadata, then the product name', async () => {
    const { client } = fakeStripe([], {
      sessions: { sub_s: { type: 'module_addon', module_id: 'lead-warming', tenant_id: TENANT } },
      products: { prod_lw: addonProductName(leadWarming.name) },
    });
    expect(await identifyAddon({ id: 'sub_s', items: { data: [{ price: { id: 'price_inline_1' } }] } }, client))
      .toEqual({ moduleId: 'lead-warming', match: 'checkout_session', tenantClaim: TENANT });
    expect(await identifyAddon({ id: 'sub_n', items: { data: [{ price: { id: 'price_inline_2', product: 'prod_lw' } }] } }, client))
      .toEqual({ moduleId: 'lead-warming', match: 'product_name', tenantClaim: null });
    expect(await identifyAddon({ id: 'sub_o', items: { data: [{ price: { id: 'price_other', product: 'prod_other' } }] } }, client))
      .toBeNull();
  });
});

describe('planAddonBackfill (dry run)', () => {
  const legacy: BackfillStripeSubscription = {
    id: 'sub_legacy', status: 'active', customer: 'cus_1',
    items: { data: [{ price: { id: 'price_inline', product: 'prod_lw', unit_amount: 3500, currency: 'usd' }, quantity: 1 }] },
  };

  it('lists the legacy add-on with the row it covers and writes nothing', async () => {
    const { client, metadataWrites } = fakeStripe([
      legacy,
      { id: 'sub_plan', status: 'active', customer: 'cus_1', items: { data: [{ price: { id: 'price_pro_m' } }] } },
      { id: 'sub_old', status: 'canceled', customer: 'cus_1', metadata: { type: 'module_addon', module_id: 'lead-warming' } },
    ], { products: { prod_lw: addonProductName(leadWarming.name) } });

    const plan = await planAddonBackfill(client);
    expect(plan.scanned).toBe(3);
    expect(plan.candidates).toEqual([expect.objectContaining({
      subscriptionId: 'sub_legacy', tenantId: TENANT, moduleId: 'lead-warming', match: 'product_name',
      ledger: 'missing', tenantModule: 'active', metadataMissing: true, tenantSubscriptionIdIsAddon: true,
      amount: '35.00', currency: 'usd',
    })]);
    expect(plan.skipped).toEqual([
      { subscriptionId: 'sub_plan', reason: 'plan_price', detail: 'pro' },
      expect.objectContaining({ subscriptionId: 'sub_old', reason: 'not_live' }),
    ]);
    expect(s.inserts).toEqual([]);
    expect(metadataWrites).toEqual([]);
    expect(formatPlan(plan)).toContain('WRITE purchase record, COPY metadata');
  });

  it('reports a recorded purchase and a subscription with no matching tenant', async () => {
    s.ledger = [{ eventType: 'module_addon.purchased' }];
    const { client } = fakeStripe([
      { ...legacy, metadata: { type: 'module_addon', module_id: 'lead-warming', tenant_id: TENANT } },
      { ...legacy, id: 'sub_orphan', customer: 'cus_unknown', metadata: { type: 'module_addon', module_id: 'lead-warming' } },
    ]);
    const plan = await planAddonBackfill(client);
    expect(plan.candidates).toEqual([expect.objectContaining({ ledger: 'recorded', metadataMissing: false })]);
    expect(plan.skipped).toEqual([expect.objectContaining({ subscriptionId: 'sub_orphan', reason: 'no_tenant' })]);
  });
});

describe('applyAddonBackfill', () => {
  const sub: BackfillStripeSubscription = {
    id: 'sub_legacy', status: 'active', customer: 'cus_1',
    items: { data: [{ price: { id: 'price_inline', product: 'prod_lw', unit_amount: 3500, currency: 'usd' } }] },
  };

  it('writes the purchase in the tenant context and copies the metadata onto the subscription', async () => {
    const { client, metadataWrites } = fakeStripe([sub], { products: { prod_lw: addonProductName(leadWarming.name) } });
    const plan = await planAddonBackfill(client);
    const result = await applyAddonBackfill(plan, client);
    expect(result).toEqual({ ledgerWritten: 1, ledgerAlreadyRecorded: 0, metadataCopied: 1 });
    expect(s.inserts).toEqual([expect.objectContaining({
      tenantId: TENANT, eventType: 'module_addon.purchased', stripeSubscriptionId: 'sub_legacy', amount: '35.00',
      metadata: expect.objectContaining({ module_id: 'lead-warming', source: 'backfill-addon-purchases', match: 'product_name' }),
    })]);
    expect(s.contexts.every(t => t === TENANT)).toBe(true);
    expect(metadataWrites).toEqual([['sub_legacy', { tenant_id: TENANT, type: 'module_addon', module_id: 'lead-warming' }]]);
  });

  it('is idempotent: a second run writes no ledger row', async () => {
    const { client } = fakeStripe([sub], { products: { prod_lw: addonProductName(leadWarming.name) } });
    const plan = await planAddonBackfill(client);
    await applyAddonBackfill(plan, client);
    s.inserts = [];
    const again = await applyAddonBackfill(plan, client);
    expect(again.ledgerWritten).toBe(0);
    expect(again.ledgerAlreadyRecorded).toBe(1);
    expect(s.inserts).toEqual([]);
  });
});

describe('script entry', () => {
  it('refuses to run without STRIPE_SECRET_KEY', () => {
    expect(refuseWithoutStripeKey({})).toMatch(/STRIPE_SECRET_KEY/);
    expect(refuseWithoutStripeKey({ STRIPE_SECRET_KEY: '  ' })).toMatch(/STRIPE_SECRET_KEY/);
    expect(refuseWithoutStripeKey({ STRIPE_SECRET_KEY: 'sk_test_x' })).toBeNull();
  });
  it('is a dry run unless --apply is given', () => {
    expect(parseBackfillArgs([]).apply).toBe(false);
    expect(parseBackfillArgs(['--apply']).apply).toBe(true);
    expect(() => parseBackfillArgs(['--yes'])).toThrow(/unknown argument/);
  });
  it('the add-on checkout names its product the way the backfill matches it', async () => {
    const { readFileSync } = await import('node:fs');
    const route = readFileSync('app/api/tenant/billing/modules/route.ts', 'utf8');
    expect(route).toContain('productName: addonProductName(manifest.name)');
  });
});

describe('grandfathered add-ons in the report', () => {
  const plan = {
    scanned: 1, skipped: [],
    candidates: [{
      subscriptionId: 'sub_legacy', stripeStatus: 'active', tenantId: TENANT, moduleId: 'lead-warming', match: 'product_name' as const,
      ledger: 'missing' as const, tenantModule: 'active' as const, metadataMissing: true, tenantSubscriptionIdIsAddon: false,
      amount: '35.00', currency: 'usd',
    }],
  };
  it('lists each active unpaid add-on and whether a Stripe subscription covers it', () => {
    const out = formatGrandfathered([
      { tenantId: TENANT, tenantName: 'Acme', plan: 'pro', moduleId: 'lead-warming', lastLedgerEvent: null },
      { tenantId: TENANT, tenantName: 'Acme', plan: 'pro', moduleId: 'sales-quotes', lastLedgerEvent: 'module_addon.ended' },
    ], plan);
    expect(out).toContain('Grandfathered add-ons (active, no purchase record): 2');
    expect(out).toMatch(/module=lead-warming last_ledger=none: covered by a live Stripe add-on subscription/);
    expect(out).toMatch(/module=sales-quotes last_ledger=module_addon.ended: NO Stripe subscription pays for it/);
  });
  it('says none when there are none', () => {
    expect(formatGrandfathered([], plan)).toMatch(/: none\.$/);
  });
  it('the dry run prints the grandfathering report (both modes do)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('scripts/backfill-addon-purchases.ts', 'utf8');
    const main = src.slice(src.indexOf('async function main'));
    expect(main).toContain('const grandfathered = await findGrandfatheredAddons();');
    expect(main.indexOf('findGrandfatheredAddons()')).toBeLessThan(main.indexOf('if (args.json)'));
    expect(main).toContain('console.log(formatGrandfathered(grandfathered, plan));');
  });
});
