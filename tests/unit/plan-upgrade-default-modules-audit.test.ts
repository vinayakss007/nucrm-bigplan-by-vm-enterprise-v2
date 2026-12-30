/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * A plan change through the billing webhooks installs the new plan's default modules.
 *
 * Signup runs installDefaultModules, and the super-admin tenant PATCH does too, but the Stripe and
 * Razorpay webhooks only moved tenants.plan_id: a tenant upgrading from starter to pro paid for
 * pro and kept starter's modules. applyTenantBillingPatch (the one write path both webhooks use)
 * now installs the plan's defaults in a savepoint, additively, and never removes modules.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => {
  const tenantsTable = { id: 'tenants.id', _name: 'tenants' };
  const modulesTable = { id: 'modules.id', _name: 'modules' };
  const tenantModulesTable = { tenantId: 'tm.tenant_id', moduleId: 'tm.module_id', _name: 'tenant_modules' };
  const state = {
    registry: [] as Array<{ id: string }>,
    tenantModuleInserts: [] as Array<Array<Record<string, unknown>>>,
    conflictDoNothing: 0,
    savepoints: 0,
    savepointFails: false,
    tenantRowCount: 1,
  };
  const tx: Record<string, unknown> = {
    update: () => ({ set: () => ({ where: async () => ({ rowCount: state.tenantRowCount }) }) }),
    select: () => ({ from: () => ({ where: async () => state.registry }) }),
    insert: (table: unknown) => ({
      values: (rows: Array<Record<string, unknown>>) => {
        if (table === tenantModulesTable) state.tenantModuleInserts.push(rows);
        return { onConflictDoNothing: async () => { state.conflictDoNothing++; } };
      },
    }),
  };
  tx['transaction'] = async (fn: (sp: unknown) => Promise<unknown>) => {
    state.savepoints++;
    if (state.savepointFails) throw new Error('savepoint failed');
    return fn(tx);
  };
  return { tx, state, tenantsTable, modulesTable, tenantModulesTable };
});

vi.mock('@/drizzle/db', () => ({
  db: { query: { tenants: { findFirst: async () => ({ id: 'x' }) } }, transaction: async (fn: (t: unknown) => unknown) => fn(m.tx) },
}));
vi.mock('@/drizzle/schema', () => ({ tenants: m.tenantsTable }));
vi.mock('@/drizzle/schema/modules', () => ({ modules: m.modulesTable, tenantModules: m.tenantModulesTable }));
vi.mock('@/lib/templates/resolve', () => ({ resolveTemplate: async () => null }));
const logError = vi.fn();
vi.mock('@/lib/errors-server', () => ({ logError: (...a: unknown[]) => logError(...a) }));
const loggerError = vi.fn();
vi.mock('@/lib/logger', () => ({ logger: { error: (...a: unknown[]) => loggerError(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { installPlanDefaultModules, getDefaultModulesForPlan } from '@/lib/modules/auto-install';
import { applyTenantBillingPatch } from '@/lib/db/billing-webhook-context';
import type { RlsTransaction } from '@/lib/db/rls';

const TENANT = '10000000-0000-4000-8000-000000000001';
const tx = m.tx as unknown as RlsTransaction;

beforeEach(() => {
  m.state.registry = getDefaultModulesForPlan('pro').map(id => ({ id }));
  m.state.tenantModuleInserts = [];
  m.state.conflictDoNothing = 0;
  m.state.savepoints = 0;
  m.state.savepointFails = false;
  m.state.tenantRowCount = 1;
  logError.mockClear();
  loggerError.mockClear();
});

describe('installPlanDefaultModules', () => {
  it('inserts every registered default of the plan, idempotently', async () => {
    const n = await installPlanDefaultModules(tx, TENANT, 'pro');
    expect(n).toBe(getDefaultModulesForPlan('pro').length);
    const rows = m.state.tenantModuleInserts[0]!;
    expect(rows.map(r => r['moduleId'])).toEqual(expect.arrayContaining(['ai-assistant', 'analytics-pro', 'forms-builder']));
    expect(rows.every(r => r['tenantId'] === TENANT && r['status'] === 'active')).toBe(true);
    expect(m.state.conflictDoNothing).toBe(1);
  });

  it('skips and logs defaults missing from the registry, never writing the registry', async () => {
    m.state.registry = [{ id: 'core-crm' }];
    const n = await installPlanDefaultModules(tx, TENANT, 'pro');
    expect(n).toBe(1);
    expect(m.state.tenantModuleInserts[0]!.map(r => r['moduleId'])).toEqual(['core-crm']);
    expect(loggerError).toHaveBeenCalledWith(expect.stringContaining('missing from the registry'), expect.objectContaining({ planId: 'pro' }));
  });
});

describe('applyTenantBillingPatch installs the new plan defaults', () => {
  it('a patch that sets planId installs that plan\'s defaults in a savepoint', async () => {
    const out = await applyTenantBillingPatch(tx, TENANT, { planId: 'pro', status: 'active' });
    expect(out).toBe('applied');
    expect(m.state.savepoints).toBe(1);
    expect(m.state.tenantModuleInserts).toHaveLength(1);
    expect(m.state.tenantModuleInserts[0]!.map(r => r['moduleId'])).toEqual(expect.arrayContaining(['ai-assistant']));
  });

  it('a patch without planId installs nothing', async () => {
    await applyTenantBillingPatch(tx, TENANT, { status: 'past_due' });
    expect(m.state.savepoints).toBe(0);
    expect(m.state.tenantModuleInserts).toHaveLength(0);
  });

  it('a module install failure is logged and does not lose the plan change', async () => {
    m.state.savepointFails = true;
    const out = await applyTenantBillingPatch(tx, TENANT, { planId: 'pro' });
    expect(out).toBe('applied');
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({
      context: 'billing webhook plan default modules',
      metadata: { tenantId: TENANT, planId: 'pro' },
    }));
  });

  it('a downgrade adds the lower plan\'s defaults and removes nothing', async () => {
    m.state.registry = getDefaultModulesForPlan('free').map(id => ({ id }));
    await applyTenantBillingPatch(tx, TENANT, { planId: 'free' });
    expect(m.state.tenantModuleInserts[0]!.map(r => r['moduleId']).sort()).toEqual(['automation-basic', 'core-crm']);
    // The mock has no delete and the update only targets tenants: nothing else could have run.
  });

  it('an unknown tenant (0 rows, row absent) installs nothing', async () => {
    const { db } = await import('@/drizzle/db');
    m.state.tenantRowCount = 0;
    const spy = vi.spyOn(db.query.tenants, 'findFirst').mockResolvedValueOnce(undefined as never);
    expect(await applyTenantBillingPatch(tx, TENANT, { planId: 'pro' })).toBe('unknown_tenant');
    expect(m.state.tenantModuleInserts).toHaveLength(0);
    spy.mockRestore();
  });
});
