// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

type QueryResult = {
  data?: unknown
  error: Error | null
  isLoading: boolean
  refetch: ReturnType<typeof vi.fn>
}

const registry = vi.hoisted(() => ({ byUrl: {} as Record<string, QueryResult> }))

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    registry.byUrl[url] ?? { data: undefined, error: null, isLoading: false, refetch: vi.fn() },
}))
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}))
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'tn-1' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/superadmin/tenants/tn-1',
}))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}))

import TenantDetailPage from '@/app/superadmin/tenants/[id]/page'

const TENANT_URL = '/api/superadmin/tenants/tn-1'
const LONG_SLUG = 'b'.repeat(90)

afterEach(() => {
  cleanup()
  registry.byUrl = {}
})

describe('mobile batch 5 follow-up (#4455, from #4442)', () => {
  it('wraps a long unbroken slug instead of overflowing the title block', () => {
    registry.byUrl = {
      [TENANT_URL]: {
        data: {
          data: {
            id: 'tn-1', name: 'Acme Freight', slug: LONG_SLUG, plan_id: 'pro', plan_name: 'Pro',
            status: 'active', billing_type: 'manual', billing_email: 'accounts@acme.test',
            owner_name: 'Ada Operator', owner_email: 'ada@acme.test',
            created_at: '2026-01-05T00:00:00Z', trial_ends_at: null, manual_paid_until: null,
            admin_notes: '', member_count: 7,
          },
        },
        error: null,
        isLoading: false,
        refetch: vi.fn(),
      },
    }

    const { container } = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}
      >
        <TenantDetailPage />
      </QueryClientProvider>,
    )

    const heading = container.querySelector('h1')!
    expect(heading.textContent).toContain('Acme Freight')

    const titleBlock = heading.parentElement!
    const slugLine = [...titleBlock.querySelectorAll('p')].find((p) => p.textContent?.startsWith('Slug:'))!
    expect(slugLine.textContent).toContain(LONG_SLUG)
    expect(slugLine.classList.contains('break-words')).toBe(true)
  })
})
