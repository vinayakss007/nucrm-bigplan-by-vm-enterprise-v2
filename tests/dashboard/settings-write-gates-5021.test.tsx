// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5021 — settings pages whose APIs need admin / settings.manage rendered full
 * write controls to every member, and answered 403 only after the click.
 *
 * Pins, per page, what a member without the permission sees and what a user
 * with it sees:
 *   - territories and custom fields: no add / edit / delete controls without
 *     settings.manage (every write on both routes calls requirePerm);
 *   - general: no Save, the form is a disabled fieldset, and the data export is
 *     hidden without settings.manage (PATCH /workspace is admin-only);
 *   - nothing is hidden before /api/tenant/me has answered, so an admin never
 *     sees a read-only flash;
 *   - the provider's can() follows the server's rule (admin, `all`, or the
 *     named permission).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const identity = vi.hoisted(() => ({
  isAdmin: false,
  failed: false,
  ready: true,
  can: (_p: string) => false,
}));

const meResponse = vi.hoisted(() => ({
  value: undefined as undefined | { is_admin?: boolean; is_super_admin?: boolean; permissions?: Record<string, boolean> },
}));

// Stable result objects: the general page re-seeds its form in an effect keyed on the
// workspace object, so a mock that returns a fresh object each render loops forever.
const results = vi.hoisted(() => {
  const mk = (data: unknown) => ({ data, error: null, isLoading: false, refetch: () => undefined });
  return {
    territories: mk({ data: [{ id: 'T1', name: 'EMEA', type: 'geographic', parentId: null, geoConfig: {}, createdAt: '2026-01-01' }] }),
    fields: mk({ fields: [{ id: 'F1', field_label: 'Tier', field_key: 'tier', field_type: 'text', is_required: false, is_searchable: false, is_calculated: false, display_order: 1 }] }),
    workspace: mk({ data: { name: 'Acme', primaryColor: '#0f766e', subdomain: 'acme', planId: 'free', settings: {} } }),
    features: mk({ features: [] }),
    me: (value: unknown) => mk(value),
  };
});

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) => {
    if (url === '/api/tenant/me') return results.me(meResponse.value);
    if (url === '/api/tenant/territories') return results.territories;
    if (url === '/api/tenant/workspace') return results.workspace;
    if (String(url).includes('features')) return results.features;
    if (String(url).includes('custom-fields')) return results.fields;
    return results.features;
  },
}));
vi.mock('@/components/tenant/settings/settings-identity', async (orig) => {
  const actual = await orig<typeof import('@/components/tenant/settings/settings-identity')>();
  // Keep the real hook reachable so the provider's own can() can be probed on the same context instance.
  return {
    ...actual,
    useSettingsIdentity: () => identity,
    // Same rule as the real hook, read from the test identity.
    useSettingsPermission: (perm: string) => !identity.ready || identity.can(perm),
    realUseSettingsIdentity: actual.useSettingsIdentity,
    realUseSettingsPermission: actual.useSettingsPermission,
  };
});
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmThen: (_m: string, fn: () => unknown) => fn(), ConfirmDialog: () => null }));
vi.mock('next/image', () => ({ default: () => <span /> }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/tenant/settings/general',
}));

import TerritoriesPage from '@/app/tenant/settings/territories/page';
import CustomFieldsPage from '@/app/tenant/settings/custom-fields/page';
import GeneralPage from '@/app/tenant/settings/general/page';
import WarmupDashboardPage from '@/app/tenant/settings/email/warmup/page';
import * as identityModule from '@/components/tenant/settings/settings-identity';

const { SettingsIdentityProvider } = identityModule;
const realHook = (identityModule as unknown as { realUseSettingsIdentity: typeof identityModule.useSettingsIdentity }).realUseSettingsIdentity;

const wrap = (ui: ReactNode) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

const asMember = () => Object.assign(identity, { isAdmin: false, ready: true, can: () => false });
const asManager = () => Object.assign(identity, { isAdmin: false, ready: true, can: (p: string) => p === 'settings.manage' });
const asAdmin = () => Object.assign(identity, { isAdmin: true, ready: true, can: () => true });
const unknown = () => Object.assign(identity, { isAdmin: false, ready: false, can: () => false });

beforeEach(() => { vi.clearAllMocks(); asMember(); });

describe('#5021 territories', () => {
  it('a member sees the tree but no add, edit or delete', () => {
    wrap(<TerritoriesPage />);
    expect(screen.getByText('EMEA')).toBeTruthy();
    expect(screen.queryByText('Add Territory')).toBeNull();
    expect(screen.queryByText('Edit')).toBeNull();
    expect(screen.queryByLabelText('Delete territory')).toBeNull();
    expect(screen.getByText(/View only/)).toBeTruthy();
  });

  it('a user with settings.manage gets the controls', () => {
    asManager();
    wrap(<TerritoriesPage />);
    expect(screen.getByText('Add Territory')).toBeTruthy();
    expect(screen.getByText('Edit')).toBeTruthy();
    expect(screen.getByLabelText('Delete territory')).toBeTruthy();
    expect(screen.queryByText(/View only/)).toBeNull();
  });

  it('does not hide anything before the identity read has answered', () => {
    unknown();
    wrap(<TerritoriesPage />);
    expect(screen.getByText('Add Territory')).toBeTruthy();
  });
});

describe('#5021 custom fields', () => {
  it('a member sees the fields but no add, edit or delete', () => {
    wrap(<CustomFieldsPage />);
    expect(screen.getByText(/Custom Fields \(1\)/)).toBeTruthy();
    expect(screen.queryByText('Add Field')).toBeNull();
    expect(screen.queryByTitle('Edit')).toBeNull();
    expect(screen.queryByTitle('Delete')).toBeNull();
  });

  it('a user with settings.manage gets the controls', () => {
    asManager();
    wrap(<CustomFieldsPage />);
    expect(screen.getByText('Add Field')).toBeTruthy();
    expect(screen.getByTitle('Edit')).toBeTruthy();
    expect(screen.getByTitle('Delete')).toBeTruthy();
  });
});

describe('#5021 general', () => {
  it('a member gets a disabled form, no Save and no export', () => {
    const { container } = wrap(<GeneralPage />);
    expect(screen.queryByText('Save Settings')).toBeNull();
    expect(screen.queryByText('Export All Data')).toBeNull();
    expect(container.querySelector('form fieldset')?.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/View only/)).toBeTruthy();
  });

  it('settings.manage without admin can export but still cannot save the workspace', () => {
    asManager();
    const { container } = wrap(<GeneralPage />);
    expect(screen.getByText('Export All Data')).toBeTruthy();
    expect(screen.queryByText('Save Settings')).toBeNull();
    expect(container.querySelector('form fieldset')?.hasAttribute('disabled')).toBe(true);
  });

  it('an admin gets an enabled form with Save and export', () => {
    asAdmin();
    const { container } = wrap(<GeneralPage />);
    expect(screen.getByText('Save Settings')).toBeTruthy();
    expect(screen.getByText('Export All Data')).toBeTruthy();
    expect(container.querySelector('form fieldset')?.hasAttribute('disabled')).toBe(false);
  });

  it('is not read-only before the identity read has answered', () => {
    unknown();
    wrap(<GeneralPage />);
    expect(screen.getByText('Save Settings')).toBeTruthy();
  });
});

describe('#5021 email warmup', () => {
  // Every method on /api/tenant/email-warmup requires automations.manage, the read included.
  it('a member without automations.manage sees the access notice and no setup', () => {
    wrap(<WarmupDashboardPage />);
    expect(screen.getByText('Access required')).toBeTruthy();
    expect(screen.queryByText('Setup Warmup')).toBeNull();
  });

  it('settings.manage alone is not enough', () => {
    asManager();
    wrap(<WarmupDashboardPage />);
    expect(screen.getByText('Access required')).toBeTruthy();
  });

  it('a user with automations.manage gets the dashboard', () => {
    Object.assign(identity, { isAdmin: false, ready: true, can: (p: string) => p === 'automations.manage' });
    wrap(<WarmupDashboardPage />);
    expect(screen.queryByText('Access required')).toBeNull();
    expect(screen.getAllByText('Setup Warmup').length).toBeGreaterThan(0);
  });

  it('shows neither the gate nor the controls before the identity read has answered', () => {
    unknown();
    wrap(<WarmupDashboardPage />);
    expect(screen.queryByText('Access required')).toBeNull();
    expect(screen.queryByText('Setup Warmup')).toBeNull();
  });
});

describe('#5021 SettingsIdentityProvider.can()', () => {
  function probe(perm: string) {
    let result = { can: false, ready: false };
    const Probe = () => {
      const id = realHook();
      result = { can: id.can(perm), ready: id.ready };
      return null;
    };
    wrap(<SettingsIdentityProvider><Probe /></SettingsIdentityProvider>);
    return result;
  }

  it('follows the server rule: admin, super admin, `all`, or the named permission', () => {
    meResponse.value = { is_admin: false, permissions: {} };
    expect(probe('settings.manage')).toEqual({ can: false, ready: true });
    meResponse.value = { is_admin: true, permissions: {} };
    expect(probe('settings.manage').can).toBe(true);
    meResponse.value = { is_admin: false, is_super_admin: true, permissions: {} };
    expect(probe('settings.manage').can).toBe(true);
    meResponse.value = { is_admin: false, permissions: { all: true } };
    expect(probe('settings.manage').can).toBe(true);
    meResponse.value = { is_admin: false, permissions: { 'settings.manage': true } };
    expect(probe('settings.manage').can).toBe(true);
    expect(probe('billing.manage').can).toBe(false);
  });

  it('useSettingsPermission shows controls until /me answers, then follows can()', () => {
    const realPerm = (identityModule as unknown as { realUseSettingsPermission: (p: string) => boolean }).realUseSettingsPermission;
    const show = (perm: string) => {
      let out = false;
      const Probe = () => { out = realPerm(perm); return null; };
      wrap(<SettingsIdentityProvider><Probe /></SettingsIdentityProvider>);
      return out;
    };
    meResponse.value = undefined;
    expect(show('settings.manage')).toBe(true);
    meResponse.value = { is_admin: false, permissions: {} };
    expect(show('settings.manage')).toBe(false);
    meResponse.value = { is_admin: false, permissions: { 'settings.manage': true } };
    expect(show('settings.manage')).toBe(true);
  });

  it('is not ready until /me has answered', () => {
    meResponse.value = undefined;
    expect(probe('settings.manage').ready).toBe(false);
  });
});
