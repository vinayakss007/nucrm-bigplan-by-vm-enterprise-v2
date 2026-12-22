// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { extractTemplateVariables } from '@/lib/plugins/template-vars'
import { ActionTester } from '@/components/tenant/plugins/action-tester'

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }))

describe('extractTemplateVariables (#4928)', () => {
  it('returns the ordered, de-duplicated names across path and body', () => {
    expect(
      extractTemplateVariables(
        '/repos/{{owner}}/{{repo}}/issues',
        '{"title": "{{title}}", "owner": "{{ owner }}", "repo": "{{repo}}"}'
      )
    ).toEqual(['owner', 'repo', 'title'])
  })

  it('ignores malformed braces and empty templates', () => {
    expect(extractTemplateVariables('{{}}', '{{ not-a-name }}', '{single}', '', null, undefined)).toEqual([])
  })
})

describe('ActionTester (#4928)', () => {
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { id: 'lead-1' }, responseStatus: 200, durationMs: 7 }) }));

  beforeEach(() => {
    fetchMock.mockClear()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('asks for the template variables and sends them as params', async () => {
    render(
      <ActionTester
        pluginId="p1"
        action={{ id: 'create', path: '/items', bodyTemplate: '{"name": "{{name}}"}' }}
      />
    )

    fireEvent.click(screen.getByText('Test'))
    fireEvent.change(screen.getByLabelText('name'), { target: { value: 'Ada' } })
    fireEvent.click(screen.getByText('Run'))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/tenant/plugins/p1/execute')
    expect(JSON.parse(String(init.body))).toEqual({ action: 'create', params: { name: 'Ada' } })
    // The response body is shown inline, not only as a toast.
    expect(await screen.findByText(/Success · HTTP 200 · 7ms/)).toBeTruthy()
    expect(screen.getByText(/"id": "lead-1"/)).toBeTruthy()
  })

  it('stays a one-click test when the action has no variables', () => {
    render(<ActionTester pluginId="p1" action={{ id: 'list', path: '/items' }} />)
    expect(screen.getByText('Test')).toBeTruthy()
    expect(screen.queryByText('Run')).toBeNull()
  })

  it('the plugins page no longer runs actions with empty params', () => {
    const page = readFileSync('app/tenant/plugins/page.tsx', 'utf8')
    expect(page).toContain('<ActionTester')
    expect(page).not.toContain('params: {}')
  })
})
