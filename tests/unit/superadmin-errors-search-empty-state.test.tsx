// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * A search miss is not an empty queue.
 *
 * Search on /superadmin/errors filters the loaded rows in the browser. Before
 * this, filtering everything out rendered the same "No unresolved errors —
 * system is clean ✓" as a genuinely empty queue, and Resolve All stayed on
 * screen while the operator could not see what it would resolve. Both now
 * follow the state: the miss names the search, and the mass-resolve action is
 * hidden until the filter is cleared.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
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

const searchBox = () => screen.getByPlaceholderText('Search errors...') as HTMLInputElement;

beforeEach(() => {
  queryState.byUrl = {
    '/api/superadmin/errors?resolved=false': {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        summary: { fatal_recent: 1, error_recent: 1, warn_recent: 0, last_hour: 1, last_day: 2 },
        errors: [
          { id: 'e1', level: 'fatal', message: 'Pool crash', created_at: '2026-12-21T10:00:00Z', resolved: false },
          { id: 'e2', level: 'error', message: 'SMTP refused', created_at: '2026-12-21T10:01:00Z', resolved: false },
        ],
      },
    },
  };
});

afterEach(cleanup);

describe('Errors page search miss', () => {
  it('names the search instead of claiming the system is clean', () => {
    wrapped(<ErrorsPage />);
    fireEvent.change(searchBox(), { target: { value: 'no-such-error' } });

    expect(screen.getByText(/No errors match/)).toBeTruthy();
    expect(screen.queryByText(/system is clean/)).toBeNull();
    expect(screen.getByText(/does not mean the queue is empty/)).toBeTruthy();
  });

  it('hides Resolve All while the search can hide rows, and restores it on clear', () => {
    wrapped(<ErrorsPage />);
    expect(screen.getByRole('button', { name: /resolve all/i })).toBeTruthy();

    fireEvent.change(searchBox(), { target: { value: 'no-such-error' } });
    expect(screen.queryByRole('button', { name: /resolve all/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(searchBox().value).toBe('');
    expect(screen.getByText('Pool crash')).toBeTruthy();
    expect(screen.getByRole('button', { name: /resolve all/i })).toBeTruthy();
  });
});
