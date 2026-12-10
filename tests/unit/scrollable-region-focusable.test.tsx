// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { HomeCompareTeaser } from '@/components/marketing/home/compare-teaser'
import PricingPage from '@/app/(marketing)/pricing/page'

window.matchMedia = (() => ({ matches: true })) as typeof window.matchMedia

function expectFocusableNamedRegion(region: Element | null) {
  expect(region).not.toBeNull()
  expect(region!.getAttribute('tabindex')).toBe('0')
  expect(region!.getAttribute('role')).toBe('region')
  expect(region!.getAttribute('aria-label')).toBeTruthy()
}

describe('scrollable region keyboard access', () => {
  it('makes the homepage comparison table keyboard-scrollable', () => {
    const { container } = render(<HomeCompareTeaser />)
    const scroller = container.querySelector('.overflow-x-auto')

    expectFocusableNamedRegion(scroller)
  })

  it('makes the pricing matrix keyboard-scrollable', () => {
    const { container } = render(<PricingPage />)
    const scroller = container.querySelector('#matrix .overflow-x-auto')

    expectFocusableNamedRegion(scroller)
  })
})
