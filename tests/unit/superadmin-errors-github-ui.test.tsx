// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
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
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn() },
}));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_msg: string, fn: () => unknown) => Promise.resolve(fn()),
  ConfirmDialog: () => null,
}));

import toast from 'react-hot-toast';
import ErrorsPage from '@/app/superadmin/errors/page';

function wrapped(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('Super Admin Errors page — GitHub reporting UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryState.byUrl = {};
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows GitHub status bar and Report to GitHub button for unreported errors, and GitHub link for reported errors', () => {
    queryState.byUrl['/api/superadmin/errors/github'] = {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        configured: true,
        tokenConfigured: true,
        repo: 'acme/crm',
        repoValid: true,
        minLevel: 'error',
        autoReport: true,
      },
    };
    queryState.byUrl['/api/superadmin/errors?resolved=false'] = {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        summary: { fatal_unresolved: 1, error_unresolved: 1, warn_unresolved: 0, last_hour: 2, last_day: 2 },
        errors: [
          {
            id: '11111111-1111-1111-1111-111111111111',
            level: 'error',
            message: 'Unhandled rejection',
            created_at: '2026-12-06T12:00:00Z',
            resolved: false,
            github_issue_url: null,
          },
          {
            id: '22222222-2222-2222-2222-222222222222',
            level: 'fatal',
            message: 'Pool crash',
            created_at: '2026-12-06T12:05:00Z',
            resolved: false,
            github_issue_url: 'https://github.com/acme/crm/issues/99',
          },
        ],
      },
    };

    wrapped(<ErrorsPage />);
    expect(screen.getByText(/API Connected \(acme\/crm\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Report Unreported/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Report to GitHub/i })).toBeTruthy();
    const link = screen.getByRole('link', { name: /GitHub/i }) as HTMLAnchorElement;
    expect(link.href).toBe('https://github.com/acme/crm/issues/99');
  });

  it('opens manual fallback URL when server token is not configured', async () => {
    const openMock = vi.fn();
    vi.stubGlobal('open', openMock);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          outcome: 'manual-fallback',
          fallbackUrl: 'https://github.com/acme/crm/issues/new?title=test',
        }),
      })),
    );

    queryState.byUrl['/api/superadmin/errors/github'] = {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        configured: false,
        tokenConfigured: false,
        repo: 'acme/crm',
        repoValid: true,
        minLevel: 'error',
        autoReport: true,
      },
    };
    queryState.byUrl['/api/superadmin/errors?resolved=false'] = {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        summary: { error_unresolved: 1 },
        errors: [
          {
            id: '11111111-1111-1111-1111-111111111111',
            level: 'error',
            message: 'Broken route',
            created_at: '2026-12-06T12:00:00Z',
            resolved: false,
          },
        ],
      },
    };

    wrapped(<ErrorsPage />);
    expect(screen.getByText(/Manual Link Mode \(acme\/crm\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Report to GitHub/i }));

    await waitFor(() => {
      expect(openMock).toHaveBeenCalledWith(
        'https://github.com/acme/crm/issues/new?title=test',
        '_blank',
        'noopener,noreferrer',
      );
    });
    expect(toast.success).toHaveBeenCalledWith('Opened pre-filled GitHub issue form');
  });
});
