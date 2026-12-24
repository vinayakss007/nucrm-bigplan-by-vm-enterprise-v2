// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4986 — the backup history shows whether a run was automatic or manual.
 * The list API now projects `initiatedAuto`, and the page reads the API's
 * camelCase fields instead of the snake_case names it never sent.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const H = vi.hoisted(() => ({
  backup: {
    id: 'b-1',
    status: 'completed',
    initiatedAuto: true,
    sizeBytes: 2048,
    createdAt: '2026-12-22T00:00:00Z',
    expiresAt: null as string | null,
    metadata: null as Record<string, unknown> | null,
  },
}));

vi.mock('@/lib/query/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/query/client')>();
  return {
    ...actual,
    useApiQuery: (_key: unknown, url: string) => {
      if (url.includes('list=recent')) return { data: { data: [H.backup] }, isLoading: false, error: null, refetch: vi.fn() };
      if (url.includes('critical=true')) return { data: { deleted: [], stats: {} }, isLoading: false, error: null, refetch: vi.fn() };
      return { data: { data: [] }, isLoading: false, error: null, refetch: vi.fn() };
    },
  };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import BackupsPage from '@/app/superadmin/backups/page';

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><BackupsPage /></QueryClientProvider>);
  // The history table is the History tab (schedules is the default).
  fireEvent.click(screen.getByRole('button', { name: /history/i }));
  return view;
}

beforeEach(() => {
  H.backup.initiatedAuto = true;
});

describe('backup history auto vs manual (#4986)', () => {
  it('labels an automatic run', () => {
    mount();
    expect(screen.getByText('Auto')).toBeTruthy();
    expect(screen.queryByText('Manual')).toBeNull();
  });

  it('labels a manual run', () => {
    H.backup.initiatedAuto = false;
    mount();
    expect(screen.getByText('Manual')).toBeTruthy();
  });

  it('renders the API camelCase fields instead of blanks', () => {
    mount();
    // sizeBytes is formatted, not the missing `data_size` (which rendered blank).
    expect(screen.getByText(/KB/)).toBeTruthy();
  });
});
