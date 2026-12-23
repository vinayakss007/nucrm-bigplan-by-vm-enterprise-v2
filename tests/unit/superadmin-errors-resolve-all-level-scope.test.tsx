// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Resolve All follows the level filter.
 *
 * The page filters the list by level, but its Resolve All button called the
 * mutation without that level: the PATCH route supports `level` for a
 * resolveAll and the UI never sent it, so an operator looking at FATAL rows
 * mass-resolved every unresolved error, warning and info row. The button now
 * passes the active level and names the scope in the confirmation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const queryState = vi.hoisted(() => ({
  byUrl: {} as Record<string, { data?: unknown; error: Error | null; isLoading: boolean; refetch: ReturnType<typeof vi.fn> }>,
}));
const confirmed = vi.hoisted(() => ({ message: '' }));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    queryState.byUrl[url] ?? { data: undefined, error: null, isLoading: false, refetch: vi.fn() },
}));
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (message: string, fn: () => unknown) => { confirmed.message = message; return fn(); },
  ConfirmDialog: () => null,
}));

import ErrorsPage from '@/app/superadmin/errors/page';

function wrapped(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  confirmed.message = '';
  queryState.byUrl = {
    '/api/superadmin/errors?resolved=false': {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        summary: { fatal_recent: 1, error_recent: 2, warn_recent: 3, last_hour: 1, last_day: 6 },
        errors: [
          { id: 'e1', level: 'fatal', message: 'Pool crash', created_at: '2026-12-21T10:00:00Z', resolved: false },
          { id: 'e2', level: 'error', message: 'SMTP refused', created_at: '2026-12-21T10:01:00Z', resolved: false },
        ],
      },
    },
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Resolve All respects the level filter', () => {
  it('sends the active level and names it in the confirmation', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    vi.stubGlobal('fetch', fetchMock);
    wrapped(<ErrorsPage />);

    fireEvent.click(screen.getByText('Fatal').closest('button') as HTMLButtonElement);
    fireEvent.click(screen.getByRole('button', { name: /resolve all/i }));

    expect(confirmed.message).toContain('FATAL');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const init = fetchMock.mock.calls[0]?.[1] as unknown as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ resolveAll: true, level: 'fatal' });
  });

  it('keeps the unscoped call when no level is selected', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    vi.stubGlobal('fetch', fetchMock);
    wrapped(<ErrorsPage />);

    fireEvent.click(screen.getByRole('button', { name: /resolve all/i }));

    expect(confirmed.message).toBe('Mark all unresolved errors as resolved?');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const init = fetchMock.mock.calls[0]?.[1] as unknown as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ resolveAll: true });
  });
});
