/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { describe, expect, it } from 'vitest'
import { focusOrderClass } from '@/lib/dashboard/focus-order'

describe('A/B: dashboard focus order (#4994)', () => {
  it('changes nothing when the flag is off', () => {
    expect(focusOrderClass('stats-pipeline', false)).toBeUndefined()
    expect(focusOrderClass('tickets-widget', false)).toBeUndefined()
  })

  it('ranks the actionable revenue widgets first on phones', () => {
    expect(focusOrderClass('stats-pipeline', true)).toBe('max-md:order-1')
    expect(focusOrderClass('tasks-list', true)).toBe('max-md:order-2')
    expect(focusOrderClass('deals-closing', true)).toBe('max-md:order-3')
  })

  it('sorts everything unranked after them', () => {
    expect(focusOrderClass('tickets-widget', true)).toBe('max-md:order-10')
  })
})
