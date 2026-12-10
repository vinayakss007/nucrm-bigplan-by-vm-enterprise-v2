// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { GovernanceMock } from '@/components/marketing/mocks'

describe('GovernanceMock scrollable region', () => {
  it('lets keyboard users scroll the permission matrix and names it', () => {
    const { container } = render(<GovernanceMock />)
    const scroller = container.querySelector('.overflow-x-auto')

    expect(scroller).not.toBeNull()
    expect(scroller!.getAttribute('tabindex')).toBe('0')
    expect(scroller!.getAttribute('role')).toBe('region')
    expect(scroller!.getAttribute('aria-label')).toBe('Role permissions table')
  })
})
