// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Logo } from '@/components/marketing/logo'

function linkFrom(container: HTMLElement): HTMLAnchorElement {
  const link = container.querySelector('a[href="/"]')
  expect(link).not.toBeNull()
  return link as HTMLAnchorElement
}

describe('Logo accessible name', () => {
  it('uses the rendered lockup instead of an overriding accessible name', () => {
    const { container } = render(<Logo href="/" />)
    const link = linkFrom(container)

    expect(link.getAttribute('aria-label')).toBeNull()
    expect(link.textContent).toContain('NuCRM')
    expect(link.textContent).toContain('by abetworks')
  })

  it('keeps an explicit name when the maker lockup is hidden', () => {
    const { container } = render(<Logo href="/" showLockup={false} />)
    const link = linkFrom(container)

    expect(link.getAttribute('aria-label')).toBe('NuCRM by abetworks — home')
    expect(link.textContent).toContain('NuCRM')
    expect(link.textContent).not.toContain('by abetworks')
  })
})
