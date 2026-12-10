// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/** #4393: mega-menu trigger `aria-controls` references an `id`'d panel; `inert` + `aria-hidden` on closed. */
import { describe, it, expect } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/' }))
import { SiteHeader } from '@/components/marketing/site-header'

describe('SiteHeader mega-menu accessibility', () => {
  it('each mega trigger `aria-controls` points at an existing `id`, panels `inert`+`aria-hidden` when closed', () => {
    const { container } = render(<SiteHeader />)
    const triggers = [...container.querySelectorAll('nav[aria-label="Main"] button[aria-haspopup="true"]')]
    expect(triggers.length).toBeGreaterThan(0)
    for (const t of triggers) {
      const controls = t.getAttribute('aria-controls')
      expect(controls).toBeTruthy()
      const panel = document.getElementById(controls!)
      expect(panel).not.toBeNull()
      expect(t.getAttribute('aria-expanded')).toBe('false')
      expect(panel!.getAttribute('aria-hidden')).toBe('true')
      // JSDOM doesn't implement `.inert`; check rendered attr + (if supported) property
      expect(panel!.hasAttribute('inert')).toBe(true)
    }
  })

  it('keyboard-opened mega menus close on Escape and restore focus to the trigger', () => {
    const { container } = render(<SiteHeader />)
    const trigger = container.querySelector<HTMLButtonElement>('nav[aria-label="Main"] button[aria-haspopup="true"]')!
    const panel = document.getElementById(trigger.getAttribute('aria-controls')!)!

    trigger.focus()
    fireEvent.focus(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(panel.getAttribute('aria-hidden')).toBe('false')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(panel.getAttribute('aria-hidden')).toBe('true')
    expect(document.activeElement).toBe(trigger)
  })
})
