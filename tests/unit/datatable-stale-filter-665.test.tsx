// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #665 (consumer side): search must fetch ONCE, with the NEW query — not a stale
 * closure `globalFilter`, and not a second auto-fetch. The shared `data-table.tsx`
 * keeps `selectedIds` accurate; these superadmin consumers wired
 * `onGlobalFilterChange` as `setGlobalFilter(f); loadData(0)`, where `loadData`
 * read `globalFilter` from the *previous* render, so the request carried the old
 * `q`. They now thread `filter` explicitly: `setGlobalFilter(f); loadData(0, f)`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'

// Capture the props handed to the shared table without rendering the real one.
let captured: Record<string, unknown> | null = null
vi.mock('@/components/ui/data-table', () => ({
  DataTable: (props: Record<string, unknown>) => { captured = props; return null },
  createSortableHeader: () => null,
  ColumnDef: {},
}))

const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ data: [], total: 0 }) }))
vi.stubGlobal('fetch', fetchMock)
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import BackupsDataTable from '@/components/superadmin/backups-data-table'
import TenantsDataTable from '@/components/superadmin/tenants-data-table'
import UsersDataTable from '@/components/superadmin/users-data-table'
import ErrorsDataTable from '@/components/superadmin/errors-data-table'

function lastQ(): string | null {
  const url = String(fetchMock.mock.calls.at(-1)?.[0] ?? '')
  return new URL(url, 'http://x').searchParams.get('q')
}

beforeEach(() => { captured = null; fetchMock.mockClear() })
afterEach(() => { vi.clearAllMocks() })

describe('#665 data-table search: single fetch with the new filter', () => {
  const cases: Array<[string, () => React.ReactElement, string]> = [
    ['backups', () => <BackupsDataTable initialBackups={[]} />, '/api/superadmin/backups'],
    ['tenants', () => <TenantsDataTable initialTenants={[]} />, '/api/superadmin/tenants'],
  ]

  for (const [name, el, endpoint] of cases) {
    it(`${name}: onGlobalFilterChange fires once and uses the new query`, async () => {
      render(el())
      const onGlobalFilterChange = captured!.onGlobalFilterChange as (f: string) => void
      fetchMock.mockClear()
      await act(async () => { onGlobalFilterChange('acme') })
      const calls = fetchMock.mock.calls.filter((c) => String(c[0]).startsWith(endpoint))
      expect(calls.length).toBe(1) // not a double fetch
      expect(lastQ()).toBe('acme') // not stale ''
      expect(String(calls[0][0])).toContain('q=acme')
    })
  }

  it('users: onGlobalFilterChange fires once and uses the new query', async () => {
    render(<UsersDataTable initialUsers={[]} />)
    const onGlobalFilterChange = captured!.onGlobalFilterChange as (f: string) => void
    fetchMock.mockClear()
    await act(async () => { onGlobalFilterChange('sam') })
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/superadmin/users')).length).toBe(1)
    expect(lastQ()).toBe('sam')
  })

  it('errors: onGlobalFilterChange fires once and uses the new query', async () => {
    render(<ErrorsDataTable initialErrors={[]} summary={{ total: 0 }} />)
    const onGlobalFilterChange = captured!.onGlobalFilterChange as (f: string) => void
    fetchMock.mockClear()
    await act(async () => { onGlobalFilterChange('boom') })
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/superadmin/errors')).length).toBe(1)
    expect(lastQ()).toBe('boom')
  })

  it('backups: page-size change reloads page 0 with the new limit (not stale, not none)', async () => {
    render(<BackupsDataTable initialBackups={[]} />)
    const onPageSizeChange = captured!.onPageSizeChange as (s: number) => void
    fetchMock.mockClear()
    await act(async () => { onPageSizeChange(50) })
    const calls = fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('/api/superadmin/backups'))
    expect(calls.length).toBe(1)
    const u = new URL(String(calls[0][0]), 'http://x')
    expect(u.searchParams.get('limit')).toBe('50')
    expect(u.searchParams.get('offset')).toBe('0')
  })
})
