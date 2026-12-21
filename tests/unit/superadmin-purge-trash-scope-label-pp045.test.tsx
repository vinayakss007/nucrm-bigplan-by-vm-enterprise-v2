// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * PP-045, the open half: the Danger Zone button lives on the platform settings page
 * (`app/superadmin/settings/page.tsx`) but calls the tenant-scoped `/api/tenant/trash`,
 * so it purges the signed-in admin's own workspace, not every tenant. The register's
 * remaining item was the misleading scope, and the deliberate decision was NOT to
 * widen a destructive bulk action to all tenants just because the label read "all".
 *
 * This pins the honest label/confirmation instead of the behaviour change:
 *  - the row names the workspace,
 *  - the confirmation says other tenants are untouched,
 *  - the request is still the same tenant-scoped purge (the confirm callback runs it).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const confirmMessages = vi.hoisted(() => [] as string[]);

vi.mock('@/lib/query/client', () => ({
  useApiQuery: () => ({ data: { data: {} }, error: null, isLoading: false, refetch: vi.fn() }),
}));
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn() },
}));
// Record the confirmation copy, and DO run the callback: that is what proves the
// button still issues the tenant-scoped purge request after the relabel.
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (message: string, fn: () => unknown) => {
    confirmMessages.push(message);
    return Promise.resolve(fn());
  },
  ConfirmDialog: () => null,
}));

import SettingsPage from '@/app/superadmin/settings/page';

let client: QueryClient;
const wrapped = (node: ReactNode) =>
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);

beforeEach(() => {
  confirmMessages.length = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, purged: 0 }),
  }) as unknown as Response));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('superadmin Danger Zone: purge trash names its real scope (PP-045)', () => {
  it('labels the row as this workspace, not every tenant', () => {
    wrapped(<SettingsPage />);
    expect(screen.getByText('Purge Trash in My Workspace (30+ days old)')).toBeTruthy();
  });

  it('confirms the workspace-only scope, warns that other tenants are untouched, and still purges', async () => {
    wrapped(<SettingsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Purge' }));

    expect(confirmMessages).toHaveLength(1);
    expect(confirmMessages[0]).toMatch(/YOUR workspace only/i);
    expect(confirmMessages[0]).toMatch(/Other tenants are not touched/i);
    expect(confirmMessages[0]).toMatch(/cannot be undone/i);

    const call = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call?.[0]).toBe('/api/tenant/trash');
    expect(call?.[1]).toMatchObject({ method: 'DELETE' });
    expect(JSON.parse((call?.[1] as { body: string }).body)).toEqual({ purge_all: true });
  });
});
