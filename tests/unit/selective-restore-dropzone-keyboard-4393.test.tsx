// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4393 — the selective-restore upload dropzone opened the file picker from
 * a div onClick over a `hidden` file input: mouse-only, and the input itself
 * is display:none so keyboard users could not reach the upload at all. The
 * dropzone is now a labelled button-role control activated by Enter/Space
 * (tickets-row precedent, #3857), with the mouse click unchanged.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn() },
}))
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_message: string, fn: () => unknown) => Promise.resolve(fn()),
  ConfirmDialog: () => null,
}))

import SelectiveRestorePage from '@/app/superadmin/selective-restore/page'

const ok = (data: unknown): QueryResult => ({ data, error: null, isLoading: false, refetch: vi.fn() })

afterEach(() => {
  cleanup()
  registry.byUrl = {}
})

describe('selective-restore upload dropzone is keyboard operable (#4393)', () => {
  it('opens the file picker from Enter/Space and click, as a labelled button', () => {
    registry.byUrl = {
      '/api/superadmin/selective-restore/backups': ok({ backups: [] }),
      '/api/superadmin/selective-restore/logs': ok({ logs: [] }),
    }

    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SelectiveRestorePage />
      </QueryClientProvider>,
    )

    const dropzone = screen.getByText('Upload SQL Backup File').closest('div[class*="border-dashed"]') as HTMLElement
    expect(dropzone).toBeTruthy()
    expect(dropzone.getAttribute('role')).toBe('button')
    expect(dropzone.tabIndex).toBe(0)
    expect(dropzone.getAttribute('aria-label')).toBe('Upload SQL backup file')

    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(input).toBeTruthy()
    const clickSpy = vi.spyOn(input, 'click')

    fireEvent.keyDown(dropzone, { key: 'Enter' })
    expect(clickSpy).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(dropzone, { key: ' ' })
    expect(clickSpy).toHaveBeenCalledTimes(2)

    fireEvent.click(dropzone)
    expect(clickSpy).toHaveBeenCalledTimes(3)
  })
})
