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
