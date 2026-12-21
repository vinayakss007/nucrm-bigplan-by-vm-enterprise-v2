// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * A search miss on /superadmin/tickets is not an empty queue.
 *
 * Search filters the loaded rows in the browser. Before this, filtering
 * everything out rendered the green tick and "No tickets found" — the same
 * all-clear #2829 removed from the unread branch, in the one state where the
 * page has even less evidence for it.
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

import TicketsPage from '@/app/superadmin/tickets/page';

function wrapped(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const searchBox = () => screen.getByPlaceholderText('Search tickets...') as HTMLInputElement;

beforeEach(() => {
  queryState.byUrl = {
    '/api/superadmin/tickets?status=open': {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        tickets: [
          { id: 't1', subject: 'Invoice PDF will not download', status: 'open', priority: 'high', created_at: '2026-12-21T10:00:00Z' },
        ],
        counts: { open: 1, in_progress: 0, resolved: 0, critical: 0 },
      },
    },
  };
});

afterEach(cleanup);

describe('Tickets page search miss', () => {
  it('names the search instead of showing the all-clear', () => {
    wrapped(<TicketsPage />);
    expect(screen.getByText('Invoice PDF will not download')).toBeTruthy();

    fireEvent.change(searchBox(), { target: { value: 'no-such-ticket' } });

    expect(screen.getByText(/No tickets match/)).toBeTruthy();
    expect(screen.queryByText('No tickets found')).toBeNull();
    expect(screen.getByText(/does not mean the queue is empty/)).toBeTruthy();
  });

  it('restores the rows and the plain empty state when the search is cleared', () => {
    wrapped(<TicketsPage />);
    fireEvent.change(searchBox(), { target: { value: 'no-such-ticket' } });
    fireEvent.click(screen.getByRole('button', { name: /clear search/i }));

    expect(searchBox().value).toBe('');
    expect(screen.getByText('Invoice PDF will not download')).toBeTruthy();
    expect(screen.queryByText(/No tickets match/)).toBeNull();
  });
});
