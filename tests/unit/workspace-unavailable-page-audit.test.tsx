// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * /auth/workspace-unavailable, where the page lock sends a suspended,
 * cancelled or deleted workspace: it says which, and offers the other
 * workspaces, support and sign-out. The switch action refuses what
 * switchToWorkspace refuses and drops requireAuth's cached workspace.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

const { view, user, switched, invalidate, redirect } = vi.hoisted(() => ({
  view: { current: null as null | { name: string; lock: string | null }, others: [] as Array<{ id: string; name: string }> },
  user: { value: { id: 'u1', isSuperAdmin: false } as null | { id: string; isSuperAdmin: boolean } },
  switched: { value: true, calls: [] as unknown[][] },
  invalidate: vi.fn(async () => {}),
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'tok' }) }) }));
vi.mock('next/navigation', () => ({ redirect: (p: string) => redirect(p), useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/lib/auth/session', () => ({
  getCurrentUserForToken: async () => user.value,
  hashToken: async (t: string) => `hash:${t}`,
}));
vi.mock('@/lib/tenant/request-context', () => ({ requestContext: { invalidate } }));
vi.mock('@/lib/tenant/workspace-unavailable', () => ({
  loadUnavailableWorkspaceView: async () => view,
  switchToWorkspace: async (...args: unknown[]) => { switched.calls.push(args); return switched.value; },
}));

const { default: Page } = await import('@/app/auth/workspace-unavailable/page');
const { switchWorkspaceAction } = await import('@/app/auth/workspace-unavailable/actions');

beforeEach(() => {
  cleanup();
  Object.assign(view, { current: { name: 'Acme', lock: 'suspended' }, others: [] });
  user.value = { id: 'u1', isSuperAdmin: false };
  switched.value = true;
  switched.calls.length = 0;
  invalidate.mockClear();
  redirect.mockClear();
});

describe('workspace unavailable page', () => {
  it('a suspended workspace: says so, names it, offers support and sign-out', async () => {
    render(await Page());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('This workspace is suspended');
    expect(screen.getByText('Acme')).toBeTruthy();
    expect(screen.getByText(/workspace owner or an admin/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /contact support/i }).getAttribute('href')).toMatch(/^mailto:/);
    expect(screen.getByRole('button', { name: /sign out/i })).toBeTruthy();
    expect(screen.getByText('No other workspace')).toBeTruthy();
  });

  it('a closed workspace says it is closed', async () => {
    view.current = { name: 'Acme', lock: 'closed' };
    render(await Page());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('This workspace is closed');
  });

  it('lists the other workspaces as switch buttons', async () => {
    view.others = [{ id: 't2', name: 'Beta' }, { id: 't3', name: 'Gamma' }];
    const { container } = render(await Page());
    expect(screen.getByRole('button', { name: /Beta/ })).toBeTruthy();
    const ids = [...container.querySelectorAll('input[name="tenant_id"]')].map((i) => (i as HTMLInputElement).value);
    expect(ids).toEqual(['t2', 't3']);
  });

  it('a usable or trial-expired workspace has nothing to explain here', async () => {
    view.current = { name: 'Acme', lock: null };
    await expect(Page()).rejects.toThrow('NEXT_REDIRECT:/tenant/dashboard');
    view.current = { name: 'Acme', lock: 'trial_expired' };
    await expect(Page()).rejects.toThrow('NEXT_REDIRECT:/tenant/dashboard');
  });

  it('signed out goes to login; no membership to no-workspace; super admin to the console', async () => {
    user.value = null;
    await expect(Page()).rejects.toThrow('NEXT_REDIRECT:/auth/login');
    user.value = { id: 'u1', isSuperAdmin: true };
    await expect(Page()).rejects.toThrow('NEXT_REDIRECT:/superadmin/dashboard');
    user.value = { id: 'u1', isSuperAdmin: false };
    view.current = null;
    await expect(Page()).rejects.toThrow('NEXT_REDIRECT:/auth/no-workspace');
  });
});

describe('switchWorkspaceAction', () => {
  const form = (id: string) => { const f = new FormData(); f.set('tenant_id', id); return f; };

  it('switches, drops the cached auth context, and opens the dashboard', async () => {
    await expect(switchWorkspaceAction(form('t2'))).rejects.toThrow('NEXT_REDIRECT:/tenant/dashboard');
    expect(switched.calls).toEqual([['u1', 't2']]);
    expect(invalidate).toHaveBeenCalledWith('hash:tok');
  });

  it('a refused switch stays on the page and keeps the cache', async () => {
    switched.value = false;
    await expect(switchWorkspaceAction(form('t9'))).rejects.toThrow('NEXT_REDIRECT:/auth/workspace-unavailable');
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('no session: login, no switch', async () => {
    user.value = null;
    await expect(switchWorkspaceAction(form('t2'))).rejects.toThrow('NEXT_REDIRECT:/auth/login');
    expect(switched.calls).toEqual([]);
  });
});
