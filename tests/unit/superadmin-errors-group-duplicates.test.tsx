// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Repeated occurrences collapse into one row.
 *
 * The API already computes a fingerprint for each row (message + context), and
 * a cron failing every minute used to fill the whole page with the same entry.
 * Grouping keeps the newest occurrence as the row, shows the loaded count, and
 * resolves every loaded occurrence in one PATCH.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const queryState = vi.hoisted(() => ({
  byUrl: {} as Record<string, { data?: unknown; error: Error | null; isLoading: boolean; refetch: ReturnType<typeof vi.fn> }>,
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    queryState.byUrl[url] ?? { data: undefined, error: null, isLoading: false, refetch: vi.fn() },
}));
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_message: string, fn: () => unknown) => fn(),
  ConfirmDialog: () => null,
}));

import ErrorsPage from '@/app/superadmin/errors/page';

function wrapped(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const row = (id: string, message: string, fingerprint: string, created_at: string) =>
  ({ id, level: 'error', message, fingerprint, created_at, resolved: false });

beforeEach(() => {
  queryState.byUrl = {
    '/api/superadmin/errors?resolved=false': {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        summary: { fatal_recent: 0, error_recent: 3, warn_recent: 0, last_hour: 3, last_day: 3 },
        errors: [
          row('e3', 'Pool crash', 'same-fingerprint', '2026-12-21T10:02:00Z'),
          row('e2', 'Pool crash', 'same-fingerprint', '2026-12-21T10:01:00Z'),
          row('e1', 'Pool crash', 'same-fingerprint', '2026-12-21T10:00:00Z'),
          row('e4', 'SMTP refused', 'other-fingerprint', '2026-12-21T09:59:00Z'),
        ],
      },
    },
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Error Logs grouping', () => {
  it('renders one row per fingerprint with the loaded occurrence count', () => {
    wrapped(<ErrorsPage />);
    expect(screen.getAllByText('Pool crash')).toHaveLength(1);
    expect(screen.getByText('×3')).toBeTruthy();
    expect(screen.getByText('SMTP refused')).toBeTruthy();
    expect(screen.queryByText('×1')).toBeNull();
  });

  it('resolves every loaded occurrence of the group in one request', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    vi.stubGlobal('fetch', fetchMock);
    wrapped(<ErrorsPage />);

    fireEvent.click(screen.getByRole('button', { name: /resolve ×3/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const init = fetchMock.mock.calls[0]?.[1] as unknown as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ id: 'e3', ids: ['e3', 'e2', 'e1'] });
  });
});
