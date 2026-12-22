// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * The error list says when it is capped and lets the operator widen it.
 *
 * The API answers at most 50 rows by default (200 maximum) and the page never
 * sent a limit, so a full first page looked like the whole queue. The footer
 * appears only when a full page came back, asks for 100/150/200 on click, and
 * at 200 states that older entries remain in the database.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const state = vi.hoisted(() => ({
  asked: [] as string[],
  byUrl: {} as Record<string, unknown>,
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) => {
    state.asked.push(url);
    return { data: state.byUrl[url], error: null, isLoading: false, refetch: vi.fn() };
  },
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

const row = (i: number) => ({
  id: `e${i}`,
  level: 'error',
  message: `Failure ${i}`,
  created_at: '2026-12-21T12:00:00Z',
  resolved: false,
});

function payload(n: number) {
  return {
    summary: { fatal_recent: 0, error_recent: n, warn_recent: 0, last_hour: n, last_day: n },
    errors: Array.from({ length: n }, (_, i) => row(i)),
  };
}

beforeEach(() => {
  state.asked = [];
  state.byUrl = {};
});

afterEach(cleanup);

describe('Error Logs list cap', () => {
  it('offers the next page only when the first one came back full', () => {
    state.byUrl['/api/superadmin/errors?resolved=false'] = payload(50);
    wrapped(<ErrorsPage />);

    const more = screen.getByRole('button', { name: /load 50 more/i });
    fireEvent.click(more);

    expect(state.asked).toContain('/api/superadmin/errors?resolved=false&limit=100');
  });

  it('stays out of the way when the whole queue fits', () => {
    state.byUrl['/api/superadmin/errors?resolved=false'] = payload(2);
    wrapped(<ErrorsPage />);

    expect(screen.queryByRole('button', { name: /load 50 more/i })).toBeNull();
  });

  it('says the 200-row ceiling is a ceiling, not the whole table', () => {
    // Four full pages: 50 -> 100 -> 150 -> 200.
    for (const n of [50, 100, 150, 200]) {
      state.byUrl[`/api/superadmin/errors?resolved=false${n > 50 ? `&limit=${n}` : ''}`] = payload(n);
    }
    wrapped(<ErrorsPage />);
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole('button', { name: /load 50 more/i }));
    }

    expect(screen.queryByRole('button', { name: /load 50 more/i })).toBeNull();
    expect(screen.getByText(/newest 200 entries \(the API maximum\)/)).toBeTruthy();
    expect(state.asked).toContain('/api/superadmin/errors?resolved=false&limit=200');
  });
});
