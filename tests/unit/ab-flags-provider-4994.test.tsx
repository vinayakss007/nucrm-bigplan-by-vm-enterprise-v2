// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AbFlagsProvider, useAbFlag } from '@/components/shared/ab-flags-provider'

function Probe({ name }: { name: string }) {
  return <span>{useAbFlag(name) ? 'B' : 'A'}</span>
}

describe('A/B UI flag harness (#4994)', () => {
  it('renders A when there is no provider at all', () => {
    render(<Probe name="ui-mobile-table-cards" />)
    expect(screen.getByText('A')).toBeTruthy()
  })

  it('renders A for a key the provider does not carry', () => {
    render(
      <AbFlagsProvider flags={{ 'ui-mobile-bottom-sheet': true }}>
        <Probe name="ui-mobile-table-cards" />
      </AbFlagsProvider>
    )
    expect(screen.getByText('A')).toBeTruthy()
  })

  it('renders B only while the flag is exactly true', () => {
    const { rerender } = render(
      <AbFlagsProvider flags={{ 'ui-mobile-table-cards': true }}>
        <Probe name="ui-mobile-table-cards" />
      </AbFlagsProvider>
    )
    expect(screen.getByText('B')).toBeTruthy()

    rerender(
      <AbFlagsProvider flags={{ 'ui-mobile-table-cards': false }}>
        <Probe name="ui-mobile-table-cards" />
      </AbFlagsProvider>
    )
    expect(screen.getByText('A')).toBeTruthy()
  })

  it('the tenant layout resolves only the A/B keys and hands them down', () => {
    const layout = readFileSync('app/tenant/layout.tsx', 'utf8')
    expect(layout).toContain('AB_UI_FLAG_KEYS.map')
    expect(layout).toContain("isEnabled(key, { tenantId: ctx.tenantId, userId: ctx.userId })")
    expect(layout).toContain('<AbFlagsProvider flags={abFlags}>')
  })
})
