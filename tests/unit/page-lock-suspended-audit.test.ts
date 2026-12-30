/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * The page lock (lib/tenant/context.ts) handled only an expired trial, so a
 * suspended, cancelled or soft-deleted workspace rendered every page while its
 * API calls answered 403 TENANT_INACTIVE (lib/auth/tenant-access.ts). It now
 * redirects those workspaces to /auth/workspace-unavailable, and the switch
 * that page offers only lands on a live workspace the user belongs to.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WORKSPACE_UNAVAILABLE_PATH, canSwitchToWorkspace, workspaceLock } from '@/lib/tenant/workspace-lock';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const PAST = new Date(NOW - 86_400_000);
const FUTURE = new Date(NOW + 86_400_000);

describe('workspaceLock', () => {
  const lock = (status: string | null, deletedAt: Date | null = null, trialEndsAt: Date | null = null) =>
    workspaceLock({ status, deletedAt, trialEndsAt }, NOW);

  it('suspended is "suspended"; cancelled and soft-deleted are "closed"', () => {
    expect(lock('suspended')).toBe('suspended');
    expect(lock('cancelled')).toBe('closed');
    expect(lock('active', PAST)).toBe('closed');
    expect(lock('suspended', PAST)).toBe('closed');
    expect(lock('trialing', PAST, FUTURE)).toBe('closed');
  });

  it('a lapsed trial keeps its own lock, a usable workspace has none', () => {
    expect(lock('trial_expired')).toBe('trial_expired');
    expect(lock('trialing', null, PAST)).toBe('trial_expired');
    expect(lock('trialing', null, FUTURE)).toBeNull();
    expect(lock('active')).toBeNull();
    expect(lock('past_due')).toBeNull();
  });

  it('only suspended, cancelled and deleted workspaces are not switchable', () => {
    expect(canSwitchToWorkspace({ status: 'active', deletedAt: null })).toBe(true);
    expect(canSwitchToWorkspace({ status: 'trial_expired', deletedAt: null })).toBe(true);
    expect(canSwitchToWorkspace({ status: 'suspended', deletedAt: null })).toBe(false);
    expect(canSwitchToWorkspace({ status: 'cancelled', deletedAt: null })).toBe(false);
    expect(canSwitchToWorkspace({ status: 'active', deletedAt: PAST })).toBe(false);
  });
});

// ── requireTenantCtx and the switch, over a transaction double ───────────────
const { selectResults, updates, redirect, headerPath } = vi.hoisted(() => ({
  selectResults: [] as unknown[][],
  updates: [] as unknown[],
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
  headerPath: { value: '/tenant/dashboard' },
}));

function chain() {
  const rows = selectResults.shift() ?? [];
  const c: Record<string, unknown> = {};
  for (const m of ['from', 'innerJoin', 'leftJoin', 'where', 'orderBy', 'limit']) c[m] = () => c;
  c['then'] = (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(rows).then(res, rej);
  return c;
}
const tx = {
  select: () => chain(),
  update: () => ({ set: (v: unknown) => ({ where: () => { updates.push(v); return Promise.resolve([]); } }) }),
};

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'tok' }) }),
  headers: async () => ({ get: (k: string) => (k === 'x-pathname' ? headerPath.value : null) }),
}));
vi.mock('next/navigation', () => ({ redirect: (p: string) => redirect(p) }));
vi.mock('@/lib/auth/session', () => ({ getCurrentUserForToken: async () => ({ id: 'u1' }) }));
vi.mock('@/drizzle/db', () => ({ db: {} }));
vi.mock('@/lib/db/rls', () => ({
  setTenantContext: vi.fn(async () => {}),
  withUserContext: async (_u: string, fn: (t: typeof tx) => unknown) => fn(tx),
}));
vi.mock('@/lib/db/request-connection', () => ({ withPinnedConnection: <T>(fn: () => Promise<T>) => fn() }));

const { requireTenantCtx } = await import('@/lib/tenant/context');
const { TWO_FACTOR_SETUP_PATH } = await import('@/lib/auth/two-factor-enrollment');
const { switchToWorkspace, loadUnavailableWorkspaceView } = await import('@/lib/tenant/workspace-unavailable');

const memberRow = (over: Record<string, unknown> = {}) => ({
  user_id: 'u1', is_super_admin: false, totp_enabled: true, tenant_id: 't1', role_slug: 'member', permissions: {},
  tenant_name: 'Acme', plan_id: 'pro', primary_color: null, tenant_settings: {}, tenant_status: 'active',
  trial_ends_at: null, tenant_deleted_at: null, current_users: 1, current_contacts: 0, current_deals: 0,
  plan_name: 'Pro', max_users: 5, max_contacts: 10, max_deals: 10, max_automations: 1, features: [],
  ...over,
});

beforeEach(() => {
  selectResults.length = 0;
  updates.length = 0;
  redirect.mockClear();
  headerPath.value = '/tenant/dashboard';
});

describe('requireTenantCtx page lock for inactive workspaces', () => {
  it.each([
    ['suspended', { tenant_status: 'suspended' }],
    ['cancelled', { tenant_status: 'cancelled' }],
    ['soft-deleted', { tenant_deleted_at: new Date() }],
  ])('%s: redirects to the workspace-unavailable page', async (_l, over) => {
    selectResults.push([memberRow(over)]);
    await expect(requireTenantCtx()).rejects.toThrow(`NEXT_REDIRECT:${WORKSPACE_UNAVAILABLE_PATH}`);
  });

  it('also on the pages the trial lock leaves open (settings)', async () => {
    headerPath.value = '/tenant/settings/billing';
    selectResults.push([memberRow({ tenant_status: 'suspended' })]);
    await expect(requireTenantCtx()).rejects.toThrow(`NEXT_REDIRECT:${WORKSPACE_UNAVAILABLE_PATH}`);
  });

  it('wins over the 2FA enrollment redirect', async () => {
    const pastDeadline = {
      totp_enabled: false,
      tenant_settings: { login_policy: { two_factor: { enforcement: 'required' } } },
    };
    selectResults.push([memberRow(pastDeadline)]);
    await expect(requireTenantCtx()).rejects.toThrow(`NEXT_REDIRECT:${TWO_FACTOR_SETUP_PATH}`);
    selectResults.push([memberRow({ ...pastDeadline, tenant_status: 'suspended' })]);
    await expect(requireTenantCtx()).rejects.toThrow(`NEXT_REDIRECT:${WORKSPACE_UNAVAILABLE_PATH}`);
  });

  it('a super admin is outside tenant state, as in requireAuth', async () => {
    selectResults.push([memberRow({ tenant_status: 'suspended', is_super_admin: true })]);
    await expect(requireTenantCtx()).resolves.toMatchObject({ tenantId: 't1' });
  });

  it('an expired trial still goes to /tenant/trial-expired; an active workspace renders', async () => {
    selectResults.push([memberRow({ tenant_status: 'trial_expired' })]);
    await expect(requireTenantCtx()).rejects.toThrow('NEXT_REDIRECT:/tenant/trial-expired');
    selectResults.push([memberRow()]);
    await expect(requireTenantCtx()).resolves.toMatchObject({ tenantId: 't1', tenant: { status: 'active' } });
  });
});

const T2 = '0f9d0000-0000-4000-8000-000000000002';

describe('switchToWorkspace', () => {
  it('sets last_tenant_id for an active membership of a live workspace', async () => {
    selectResults.push([{ status: 'trialing', deletedAt: null }]);
    await expect(switchToWorkspace('u1', T2)).resolves.toBe(true);
    expect(updates).toEqual([{ lastTenantId: T2 }]);
  });

  it.each([
    ['not a member (no row)', []],
    ['suspended', [{ status: 'suspended', deletedAt: null }]],
    ['cancelled', [{ status: 'cancelled', deletedAt: null }]],
    ['deleted', [{ status: 'active', deletedAt: new Date() }]],
  ])('refuses a target that is %s, writing nothing', async (_l, rows) => {
    selectResults.push(rows);
    await expect(switchToWorkspace('u1', T2)).resolves.toBe(false);
    expect(updates).toEqual([]);
  });

  it('refuses a malformed id without a query', async () => {
    await expect(switchToWorkspace('u1', "x' or 1=1")).resolves.toBe(false);
    expect(updates).toEqual([]);
  });
});

describe('loadUnavailableWorkspaceView', () => {
  it('names the current workspace and its lock, and lists only switchable others', async () => {
    selectResults.push([
      { id: 't1', name: 'Acme', status: 'suspended', deletedAt: null, trialEndsAt: null },
      { id: 't2', name: 'Live', status: 'active', deletedAt: null, trialEndsAt: null },
      { id: 't3', name: 'Gone', status: 'active', deletedAt: new Date(), trialEndsAt: null },
      { id: 't4', name: 'Closed', status: 'cancelled', deletedAt: null, trialEndsAt: null },
    ]);
    await expect(loadUnavailableWorkspaceView('u1')).resolves.toEqual({
      current: { name: 'Acme', lock: 'suspended' },
      others: [{ id: 't2', name: 'Live' }],
    });
  });

  it('no membership: no current workspace', async () => {
    selectResults.push([]);
    await expect(loadUnavailableWorkspaceView('u1')).resolves.toEqual({ current: null, others: [] });
  });
});
