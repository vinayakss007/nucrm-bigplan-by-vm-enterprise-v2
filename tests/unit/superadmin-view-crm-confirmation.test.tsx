// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const confirmThenMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));

vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: confirmThenMock,
  ConfirmDialog: () => null,
  ConfirmWithInput: () => null,
}));
vi.mock('@/components/ui/prompt-dialog', () => ({ PromptDialog: () => null }));
vi.mock('@/components/superadmin/tenant-features-panel', () => ({ default: () => null }));
vi.mock('@/hooks/use-hydrated-now', () => ({ useHydratedNow: () => null }));
vi.mock('@/lib/react/optimizations', () => ({ useDebounce: (value: string) => value }));
vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) => ({
    data: url === '/api/superadmin/me'
      ? { data: { userId: 'admin-1' } }
      : { data: [{
          id: 'tenant-1',
          name: 'Acme',
          plan_id: 'free',
          status: 'active',
          created_at: '2026-01-01T00:00:00Z',
        }] },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

import SuperAdminTenantsPage from '@/app/superadmin/tenants/page';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SuperAdmin organizations View CRM confirmation', () => {
  it('does not offer permanent tenant deletion, which the database forbids', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('app/superadmin/tenants/page.tsx', 'utf8');
    expect(src).not.toContain('Permanently Delete');
    expect(src).not.toContain('Delete permanently');
    expect(src).not.toContain('hard_delete:true');
  });
  it('does not label an impersonation confirmation as Delete', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SuperAdminTenantsPage />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    await waitFor(() => expect(confirmThenMock).toHaveBeenCalledTimes(1));
    const args = confirmThenMock.mock.calls[0]!;
    expect(args[2]).toBe('danger_only');
    expect(args[3]).toBe('View CRM');
    expect(args[3]).not.toBe('Delete');
  });
});
