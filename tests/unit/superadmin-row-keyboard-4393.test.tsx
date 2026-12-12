// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4393 — SuperAdmin expandable rows were mouse-only: the error-log header
 * (app/superadmin/errors/page.tsx) and the audit-log row
 * (components/superadmin/audit-log-client.tsx) toggle their detail panel from
 * a div onClick with no keyboard path. The audit row (no nested controls)
 * mirrors the tickets-row precedent pinned by #3857 (role="button" +
 * tabIndex + aria-expanded + Enter/Space); the error row contains real
 * buttons, so its chevron becomes the disclosure button instead.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const queryState = vi.hoisted(() => ({
  byUrl: {} as Record<string, { data?: unknown; error: Error | null; isLoading: boolean; refetch: ReturnType<typeof vi.fn> }>,
}))

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    queryState.byUrl[url] ?? { data: undefined, error: null, isLoading: false, refetch: vi.fn() },
}))
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn() },
}))
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_msg: string, fn: () => unknown) => Promise.resolve(fn()),
  ConfirmDialog: () => null,
}))

import ErrorsPage from '@/app/superadmin/errors/page'
import AuditLogClient from '@/components/superadmin/audit-log-client'

const wrapped = (node: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {node}
    </QueryClientProvider>,
  )

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  queryState.byUrl = {}
})

const auditRow = (over: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  adminEmail: 'root@corp.test',
  action: 'tenant_updated',
  targetType: 'tenant',
  targetId: '33333333-3333-4333-8333-333333333333',
  targetName: 'Acme Dashboard',
  tenantName: 'Acme Analytics',
  oldData: '{"status":"active"}',
  newData: '{"status":"trialing"}',
  createdAt: new Date().toISOString(),
  ...over,
})

describe('SuperAdmin expandable rows are keyboard operable (#4393)', () => {
  it('audit log: a row with detail is a focusable button toggled by Enter/Space; a row without is not', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          auditRow(),
          auditRow({ id: '22222222-2222-4222-8222-222222222222', targetName: 'Plain Row', oldData: null, newData: null }),
        ],
        total: 2, limit: 50, offset: 0,
      }),
    })))

    wrapped(<AuditLogClient />)
    await waitFor(() => expect(screen.getByText('Acme Dashboard')).toBeTruthy())

    const detailRow = screen.getByText('Acme Dashboard').closest('div[class*="cursor-pointer"]') as HTMLElement
    expect(detailRow).toBeTruthy()
    expect(detailRow.getAttribute('role')).toBe('button')
    expect(detailRow.tabIndex).toBe(0)
    expect(detailRow.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/"status": "trialing"/)).toBeNull()

    fireEvent.keyDown(detailRow, { key: 'Enter' })
    await waitFor(() => expect(screen.getByText(/"status": "trialing"/)).toBeTruthy())
    expect(detailRow.getAttribute('aria-expanded')).toBe('true')

    fireEvent.keyDown(detailRow, { key: ' ' })
    await waitFor(() => expect(screen.queryByText(/"status": "trialing"/)).toBeNull())
    expect(detailRow.getAttribute('aria-expanded')).toBe('false')

    const plainRow = screen.getByText('Plain Row').closest('div[class*="hover:bg-accent/20"]') as HTMLElement
    expect(plainRow.getAttribute('role')).toBeNull()
    expect(plainRow.getAttribute('aria-expanded')).toBeNull()
  })

  it('error logs: the row header is a focusable button toggled by Enter/Space (click still works)', async () => {
    queryState.byUrl = {
      '/api/superadmin/errors/github': {
        isLoading: false, error: null, refetch: vi.fn(),
        data: { configured: false, tokenConfigured: false, repo: null, repoValid: false, minLevel: 'error', autoReport: false },
      },
      '/api/superadmin/errors?resolved=false': {
        isLoading: false, error: null, refetch: vi.fn(),
        data: {
          summary: { fatal_unresolved: 0, error_unresolved: 1, warn_unresolved: 0, last_hour: 1, last_day: 1 },
          errors: [{
            id: '11111111-1111-1111-1111-111111111111',
            level: 'error',
            message: 'Unhandled rejection in worker',
            created_at: '2026-12-06T12:00:00Z',
            resolved: false,
            github_issue_url: null,
            context: { source: 'scheduler' },
          }],
        },
      },
    }

    wrapped(<ErrorsPage />)
    await waitFor(() => expect(screen.getByText('Unhandled rejection in worker')).toBeTruthy())

    // The header row contains real buttons (Resolve, GitHub), so it must NOT
    // itself be role="button" (nested interactive + name pollution — that
    // broke superadmin-errors-github-ui's by-name queries). The chevron is a
    // real disclosure button instead; the row click stays a mouse enhancement.
    const header = screen.getByText('Unhandled rejection in worker').closest('div[class*="cursor-pointer"]') as HTMLElement
    expect(header.getAttribute('role')).toBeNull()

    const toggle = screen.getByRole('button', { name: /Toggle error details: Unhandled rejection in worker/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/source: scheduler/)).toBeNull()

    fireEvent.click(toggle)
    await waitFor(() => expect(screen.getByText(/source: scheduler/)).toBeTruthy())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')

    fireEvent.click(toggle)
    await waitFor(() => expect(screen.queryByText(/source: scheduler/)).toBeNull())

    fireEvent.click(header)
    await waitFor(() => expect(screen.getByText(/source: scheduler/)).toBeTruthy())
  })
})
