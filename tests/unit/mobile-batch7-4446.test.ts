/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1
const sliceBetween = (source: string, from: string, to: string) =>
  source.slice(source.indexOf(from), source.indexOf(to))

describe('mobile batch 7 (#4446)', () => {
  it('makes the 9-tab contact detail bar scroll instead of clipping later tabs', () => {
    const source = read('components/tenant/contact-detail-client.tsx')
    const tabBar = sliceBetween(source, '{/* Tab bar */}', '{/* ── ACTIVITY TAB ── */}')
    expect(tabBar).not.toBe('')

    // Bar is bounded and scrolls horizontally; the old w-fit bar clipped
    // the later tabs (~900px of tabs) at phone widths.
    expect(tabBar).toContain('w-full max-w-full overflow-x-auto')
    expect(tabBar).not.toContain('w-fit')

    // Every tab button keeps its label on one line while scrolling.
    expect(count(tabBar, 'shrink-0 whitespace-nowrap')).toBe(1)
  })

  it('gives lead detail tabs the same overflow treatment as deal detail', () => {
    const source = read('components/tenant/lead-detail-client.tsx')
    const tabs = sliceBetween(source, '{/* Tabs */}', '{/* Tab Content */}')
    expect(tabs).not.toBe('')

    expect(tabs).toContain('border-b border-border overflow-x-auto')
    // Overview / Activities / Notes — all three buttons opted in.
    expect(count(tabs, 'border-b-2 shrink-0 whitespace-nowrap')).toBe(3)
  })
})
