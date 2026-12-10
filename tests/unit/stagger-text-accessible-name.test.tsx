// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { StaggerText } from '@/components/marketing/reveal'

describe('StaggerText accessible name', () => {
  it('keeps one readable copy without prohibited `aria-label` on a plain span', () => {
    window.matchMedia = (() => ({ matches: true })) as typeof window.matchMedia
    const { container } = render(<StaggerText text="Every customer." wordDelay={1} />)

    expect(container.querySelector('span[aria-label="Every customer."]')).toBeNull()

    const readableCopy = container.querySelector('.sr-only')
    expect(readableCopy?.textContent).toBe('Every customer.')

    const animatedCopies = container.querySelectorAll('.mk-stagger-word[aria-hidden="true"], .mk-stagger-word[aria-hidden=""]')
    expect(animatedCopies.length).toBeGreaterThan(0)
  })
})
