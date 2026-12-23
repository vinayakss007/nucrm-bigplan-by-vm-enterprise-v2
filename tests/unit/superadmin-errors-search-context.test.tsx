// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Error Logs search covers the source, not only the message.
 *
 * Each row renders its `context.source` / `context.context` metadata, but the
 * filter only looked at message and code, so searching for the route or cron
 * that failed ("onboarding PATCH") hid every row it should have matched.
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
        summary: { fatal_recent: 0, error_recent: 1, warn_recent: 0, last_hour: 1, last_day: 1 },
        errors: [
          {
            id: 'e1',
            level: 'error',
            code: '23503',
            message: 'Failed query: insert into "onboarding_progress"',
            created_at: '2026-12-21T12:18:38Z',
            resolved: false,
            context: { context: 'onboarding PATCH', source: 'app/api/tenant/onboarding/route.ts:325' },
          },
          {
            id: 'e2',
            level: 'error',
            message: 'SMTP relay refused the message',
            created_at: '2026-12-21T12:17:00Z',
            resolved: false,
            context: { context: 'cron/contract-renewal-check' },
          },
        ],
      },
    },
  };
});

afterEach(cleanup);

describe('Errors page search', () => {
  it('matches the logged context string', () => {
    wrapped(<ErrorsPage />);
    fireEvent.change(searchBox(), { target: { value: 'onboarding' } });

    expect(screen.getByText(/Failed query: insert into/)).toBeTruthy();
    expect(screen.queryByText('SMTP relay refused the message')).toBeNull();
  });

  it('matches the source file path', () => {
    wrapped(<ErrorsPage />);
    fireEvent.change(searchBox(), { target: { value: 'route.ts:325' } });

    expect(screen.getByText(/Failed query: insert into/)).toBeTruthy();
    expect(screen.queryByText('SMTP relay refused the message')).toBeNull();
  });

  it('is case-insensitive and still reports a genuine miss', () => {
    wrapped(<ErrorsPage />);
    fireEvent.change(searchBox(), { target: { value: 'OnBoArDiNg' } });
    expect(screen.getByText(/Failed query: insert into/)).toBeTruthy();

    fireEvent.change(searchBox(), { target: { value: 'nothing-here' } });
    expect(screen.getByText(/No errors match/)).toBeTruthy();
  });
});
