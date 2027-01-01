/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Paid module add-ons must be bought before a tenant can install them.
 *
 * ModuleRegistry.install only ran checkPlanGate, which reads `pricing[plan].enabled`, so a tenant
 * admin could POST /api/tenant/modules { module_id: 'lead-warming' } on the pro plan and get a
 * $35/month add-on for free. The PATCH { action: 'enable' } path also dropped install's result
 * and answered { ok: true } either way.
 *
 * Also covered: the Stripe webhook side that records the purchase (lib/billing/addon-subscriptions.ts),
 * because without a record the gate would lock out tenants who paid.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const s = vi.hoisted(() => ({
  tenantModuleRow: undefined as undefined | { forceEnabled?: boolean; status?: string },
  planId: 'pro',
  ledger: [] as Array<{ eventType: string }>,
  inserted: [] as Array<Record<string, unknown>>,
  upserts: 0,
}));

vi.mock('@/drizzle/db', () => {
  const chain = () => {
    const c: Record<string, unknown> = {};
    for (const k of ['from', 'where', 'orderBy', 'innerJoin']) c[k] = () => c;
    c['limit'] = async () => s.ledger;
    return c;
  };
  const db: Record<string, unknown> = {
    query: {
      tenantModules: { findFirst: async () => s.tenantModuleRow },
      modules: { findFirst: async () => undefined },
      tenants: { findFirst: async () => ({ planId: s.planId }) },
    },
    select: () => chain(),
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        s.inserted.push(v);
        return {
          onConflictDoUpdate: async () => { s.upserts++; },
          onConflictDoNothing: async () => { s.upserts++; },
          then: (r: (x: unknown) => unknown) => Promise.resolve(undefined).then(r),
        };
      },
    }),
    execute: async () => ({ rows: [] }),
  };
  db['transaction'] = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
  return { db };
});
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ tenantId: 't1', userId: 'u1', isAdmin: true }),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (h: unknown) => h }));
vi.mock('@/lib/templates/resolve', () => ({ resolveTemplate: async () => null }));

// The registry SELECT inside install's transaction and the ledger SELECT share the mock chain;
// install only needs the registry row to exist, so a non-empty ledger also satisfies it.
function registryAndLedger(rows: Array<{ eventType: string }>) {
  s.ledger = rows.length ? rows : [{ eventType: 'registry-row-only' }];
}

import { ModuleRegistry } from '@/lib/modules/registry';
import { isPaidAddon, ADDON_PURCHASED_EVENT, ADDON_ENDED_EVENT, ADDON_NOT_PURCHASED } from '@/lib/modules/addon-entitlement';
import { addonEventForStatus, addonModuleFromMetadata } from '@/lib/billing/addon-subscriptions';

beforeEach(() => {
  s.tenantModuleRow = undefined;
  s.planId = 'pro';
  s.ledger = [];
  s.inserted = [];
  s.upserts = 0;
});

describe('isPaidAddon', () => {
  const pricing = { pro: { enabled: true, price: 35 }, enterprise: { enabled: true, price: 0 }, free: { enabled: false } };
  it('is paid when the plan prices it above zero and does not ship it by default', () => {
    expect(isPaidAddon(pricing, 'pro', 'lead-warming', ['core-crm'])).toBe(true);
  });
  it('is free when the plan includes it as a default module', () => {
    expect(isPaidAddon(pricing, 'pro', 'lead-warming', ['lead-warming'])).toBe(false);
  });
  it('is free at price 0 and not an add-on where the plan does not offer it', () => {
    expect(isPaidAddon(pricing, 'enterprise', 'lead-warming', [])).toBe(false);
    expect(isPaidAddon(pricing, 'free', 'lead-warming', [])).toBe(false);
  });
});

describe('ModuleRegistry.install enforces paid add-ons', () => {
  it('refuses a paid add-on with no purchase and writes nothing', async () => {
    s.ledger = [];
    const r = await ModuleRegistry.install('t1', 'lead-warming', 'u1');
    expect(r).toMatchObject({ ok: false, code: ADDON_NOT_PURCHASED });
    expect(r.error).toMatch(/paid add-on/);
    expect(s.upserts).toBe(0);
  });

  it('installs a paid add-on when the latest ledger row is a purchase', async () => {
    registryAndLedger([{ eventType: ADDON_PURCHASED_EVENT }]);
    const r = await ModuleRegistry.install('t1', 'lead-warming', 'u1');
    expect(r.ok).toBe(true);
    expect(s.upserts).toBe(1);
  });

  it('refuses once the purchase has ended', async () => {
    s.ledger = [{ eventType: ADDON_ENDED_EVENT }];
    const r = await ModuleRegistry.install('t1', 'lead-warming', 'u1');
    expect(r).toMatchObject({ ok: false, code: ADDON_NOT_PURCHASED });
  });

  it('refuses re-enabling a disabled paid add-on without a purchase', async () => {
    s.tenantModuleRow = { forceEnabled: false, status: 'disabled' };
    const r = await ModuleRegistry.install('t1', 'lead-warming', 'u1');
    expect(r).toMatchObject({ ok: false, code: ADDON_NOT_PURCHASED });
  });

  it('keeps super-admin overrides, already-active rows and plan defaults working', async () => {
    registryAndLedger([]);
    s.tenantModuleRow = { forceEnabled: true, status: 'disabled' };
    expect((await ModuleRegistry.install('t1', 'lead-warming', 'u1')).ok).toBe(true);
    s.tenantModuleRow = { forceEnabled: false, status: 'active' };
    expect((await ModuleRegistry.install('t1', 'lead-warming', 'u1')).ok).toBe(true);
    // ai-assistant is priced 25 on pro but is a pro default module (auto-install).
    s.tenantModuleRow = undefined;
    expect((await ModuleRegistry.install('t1', 'ai-assistant', 'u1')).ok).toBe(true);
    // project-management is price 0 on pro.
    expect((await ModuleRegistry.install('t1', 'project-management', 'u1')).ok).toBe(true);
  });
});

describe('grandfathered unpaid add-ons', () => {
  it('an active paid add-on with no purchase keeps working and is logged', async () => {
    const { logger } = await import('@/lib/logger');
    const { GRANDFATHERED_ADDON_LOG } = await import('@/lib/modules/registry');
    vi.mocked(logger.warn).mockClear();
    registryAndLedger([]);
    s.tenantModuleRow = { forceEnabled: false, status: 'active' };
    expect((await ModuleRegistry.install('t1', 'lead-warming', 'u1')).ok).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(GRANDFATHERED_ADDON_LOG, expect.objectContaining({ tenantId: 't1', moduleId: 'lead-warming', plan: 'pro' }));
  });

  it('a paid-for active add-on is not logged as grandfathered', async () => {
    const { logger } = await import('@/lib/logger');
    vi.mocked(logger.warn).mockClear();
    registryAndLedger([{ eventType: ADDON_PURCHASED_EVENT }]);
    s.tenantModuleRow = { forceEnabled: false, status: 'active' };
    expect((await ModuleRegistry.install('t1', 'lead-warming', 'u1')).ok).toBe(true);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('/api/tenant/modules answers 402 ADDON_NOT_PURCHASED', () => {
  function req(method: string, body: unknown) {
    return new NextRequest('http://localhost/api/tenant/modules', {
      method,
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    });
  }

  it('POST', async () => {
    const { POST } = await import('@/app/api/tenant/modules/route');
    const res = (await (POST as (r: NextRequest) => Promise<NextResponse>)(req('POST', { module_id: 'lead-warming' })));
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: ADDON_NOT_PURCHASED } });
  });

  it('PATCH enable no longer reports success for a refused install', async () => {
    const { PATCH } = await import('@/app/api/tenant/modules/route');
    const res = (await (PATCH as (r: NextRequest) => Promise<NextResponse>)(req('PATCH', { module_id: 'lead-warming', action: 'enable' })));
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: ADDON_NOT_PURCHASED } });
  });
});

// #5305 (c): a tenant applying a template gets only what its plan allows, and is told what was
// left out; the super-admin assign route (no options) is a grant and installs everything.
describe('tenant template installs respect the plan and report skipped modules', () => {
  async function setup() {
    const autoInstall = await import('@/lib/modules/auto-install');
    const plan = vi.spyOn(ModuleRegistry, 'checkPlanGate').mockImplementation(async (_t, id) =>
      id === 'whatsapp-bot' ? { ok: false, error: 'Not available on your plan' } : { ok: true });
    const paid = vi.spyOn(ModuleRegistry, 'checkAddonEntitlement').mockImplementation(async (_t, id) =>
      id === 'lead-warming' ? { ok: false, code: ADDON_NOT_PURCHASED, error: 'paid add-on' } : { ok: true });
    const resolve = await import('@/lib/templates/resolve');
    const tpl = vi.spyOn(resolve, 'resolveTemplate').mockResolvedValue({ modules: ['core-crm', 'lead-warming', 'whatsapp-bot'] } as never);
    registryAndLedger([]);
    return { autoInstall, restore: () => { plan.mockRestore(); paid.mockRestore(); tpl.mockRestore(); } };
  }

  it('asTenant skips modules off the plan and unpurchased add-ons, and says why', async () => {
    const { autoInstall, restore } = await setup();
    try {
      const r = await autoInstall.installTemplateModules('t1', 'x', { asTenant: true });
      expect(r.installed).toBe(1);
      expect(r.failed).toEqual([]);
      expect(r.skipped).toEqual([
        { moduleId: 'lead-warming', reason: 'addon_not_purchased', message: 'paid add-on' },
        { moduleId: 'whatsapp-bot', reason: 'not_on_plan', message: 'Not available on your plan' },
      ]);
    } finally { restore(); }
  });

  it('without asTenant (super-admin assign) no gate runs and nothing is skipped', async () => {
    const { autoInstall, restore } = await setup();
    try {
      const r = await autoInstall.installTemplateModules('t1', 'x');
      expect(r.skipped).toEqual([]);
      expect(r.installed).toBe(3);
      expect(ModuleRegistry.checkPlanGate).not.toHaveBeenCalled();
      expect(ModuleRegistry.checkAddonEntitlement).not.toHaveBeenCalled();
    } finally { restore(); }
  });

  it('onboarding installs as the tenant and returns modulesSkipped; the super-admin assign route does not opt in', async () => {
    const { readFileSync } = await import('node:fs');
    const onboarding = readFileSync('app/api/tenant/onboarding/route.ts', 'utf8');
    expect(onboarding).toContain("installTemplateModules(ctx.tenantId, v.templateId, { asTenant: true })");
    expect(onboarding).toContain('modulesSkipped');
    const { execSync } = await import('node:child_process');
    const callers = execSync("grep -rl 'installTemplateModules(' app lib --include=*.ts", { encoding: 'utf8' }).trim().split('\n');
    for (const file of callers.filter(f => !f.endsWith('onboarding/route.ts') && !f.endsWith('auto-install.ts'))) {
      expect(readFileSync(file, 'utf8'), file).not.toContain('asTenant');
    }
  });
});

describe('Stripe add-on subscription mapping', () => {
  it('recognises add-on metadata only', () => {
    expect(addonModuleFromMetadata({ type: 'module_addon', module_id: 'lead-warming' })).toBe('lead-warming');
    expect(addonModuleFromMetadata({ module_id: 'lead-warming' })).toBeNull();
    expect(addonModuleFromMetadata(undefined)).toBeNull();
  });
  it('maps subscription states to ledger events', () => {
    expect(addonEventForStatus('active', false)).toBe(ADDON_PURCHASED_EVENT);
    expect(addonEventForStatus('trialing', false)).toBe(ADDON_PURCHASED_EVENT);
    expect(addonEventForStatus('canceled', false)).toBe(ADDON_ENDED_EVENT);
    expect(addonEventForStatus('active', true)).toBe(ADDON_ENDED_EVENT);
    expect(addonEventForStatus('past_due', false)).toBeNull();
  });
});

describe('add-on checkout copies its metadata onto the subscription', () => {
  it('subscription_data.metadata carries type and module_id, without a trial', async () => {
    const { mockStripeEnv, mockStripeFetch } = await import('../helpers/stripe-mock');
    mockStripeEnv();
    const restore = mockStripeFetch();
    try {
      const { createCheckoutSession } = await import('@/lib/stripe');
      await createCheckoutSession({
        tenantId: 't1',
        priceData: { currency: 'usd', unitAmount: 3500, productName: 'Lead Warming add-on', recurringInterval: 'month' },
        mode: 'subscription',
        metadata: { module_id: 'lead-warming', type: 'module_addon' },
      });
      const body = decodeURIComponent(String(vi.mocked(global.fetch).mock.calls[0]?.[1]?.body));
      expect(body).toContain('subscription_data[metadata][type]=module_addon');
      expect(body).toContain('subscription_data[metadata][module_id]=lead-warming');
      expect(body).toContain('subscription_data[metadata][tenant_id]=t1');
      expect(body).not.toContain('trial_period_days');
    } finally {
      restore();
    }
  });
});
