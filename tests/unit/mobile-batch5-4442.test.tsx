// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import Pagination from '@/components/tenant/pagination'

describe('mobile batch 5 (#4442)', () => {
  it('wraps Pagination rows instead of overflowing phone widths', () => {
    // 20 pages at limit=10: pageNums caps the visible entries at 7, plus
    // prev/next = 9 min-44px buttons plus the range label (~420px), which
    // overflowed a non-wrapping justify-between row at phone widths.
    const { container } = render(
      <Pagination total={200} offset={0} limit={10} onChange={vi.fn()} />,
    )

    const outer = container.firstElementChild!
    expect(outer.classList.contains('flex-wrap')).toBe(true)
    expect(outer.classList.contains('justify-between')).toBe(true)
    expect(outer.classList.contains('gap-2')).toBe(true)

    const buttonRow = outer.lastElementChild!
    expect(buttonRow.classList.contains('flex-wrap')).toBe(true)

    const buttons = buttonRow.querySelectorAll('button')
    expect(buttons.length).toBeGreaterThan(1)
    for (const button of buttons) {
      expect(button.classList.contains('min-h-11')).toBe(true)
      expect(button.classList.contains('min-w-11')).toBe(true)
    }
  })

  it('constrains the SuperAdmin tenant title so long names cannot squeeze the header links', () => {
    const source = readFileSync('app/superadmin/tenants/[id]/page.tsx', 'utf8')
    const header = source.slice(source.indexOf('{/* Header */}'), source.indexOf('{/* Detail Cards */}'))
    expect(header).not.toBe('')

    // Title block can shrink/truncate instead of forcing the row wide.
    expect(header).toContain('<div className="flex-1 min-w-0">')
    expect(header).toContain('break-words min-w-0')
    // Roles/Settings links keep their width.
    expect(header).toContain('<div className="flex gap-2 shrink-0">')
  })
})
