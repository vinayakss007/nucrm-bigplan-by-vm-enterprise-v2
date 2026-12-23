/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

// The modal close control: 28px before, below the 44px touch target the
// mobile header buttons already use. Same visual icon, bigger hit area.
const TARGET = 'min-h-11 min-w-11 rounded-lg hover:bg-accent flex items-center justify-center text-muted-foreground'

const FILES: Array<[string, number]> = [
  ['app/tenant/calls/page.tsx', 2],
  ['app/tenant/kb/categories/page.tsx', 1],
  ['app/tenant/kb/page.tsx', 1],
  ['app/tenant/settings/integrations/page.tsx', 1],
  ['app/tenant/settings/roles/page.tsx', 1],
  ['app/tenant/tickets/page.tsx', 1],
]

describe('dialog close buttons meet the 44px touch target (#4489)', () => {
  it.each(FILES)('%s has %i', (path, expected) => {
    expect(read(path).split(TARGET).length - 1, path).toBe(expected)
  })
})

describe('remaining phone-width controls (#4489)', () => {
  it('the sidebar toggle and kanban row action grow on phones', () => {
    expect(read('components/tenant/layout/sidebar.tsx')).toContain('min-h-11 min-w-11 flex items-center justify-center rounded-lg hover:bg-accent')
    expect(read('components/tenant/deals-kanban.tsx')).toContain('max-sm:min-h-11 max-sm:min-w-11')
  })

  it('lead pagination is a full-height touch target on phones', () => {
    expect(read('components/tenant/leads-client-new.tsx').split('max-sm:h-11').length - 1).toBe(2)
  })

  it('the picklist swatch and remove controls keep a 44px hit area around their visuals', () => {
    const source = read('app/tenant/settings/picklists/page.tsx')
    expect(source).toContain('aria-label="Change color"')
    expect(source).toContain('aria-label="Remove entry"')
    expect(source.match(/min-h-11 min-w-11/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  })

  it('the superadmin sidebar and header toggles meet the target too', () => {
    expect(read('components/superadmin/sidebar.tsx')).toContain('min-h-11 min-w-11 flex items-center justify-center rounded-md')
    expect(read('components/superadmin/header.tsx')).toContain('min-h-11 min-w-11 flex items-center justify-center rounded-lg')
  })
})
