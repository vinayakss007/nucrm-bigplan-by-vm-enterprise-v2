/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

// UI chrome that used to sit below the app's 10px floor for small labels.
// 8-9px is unreadable at phone widths (the mobile root font-size is 100%),
// so these files must never regress below 10px again.
const FLOORED = [
  'app/superadmin/billing/page.tsx',
  'app/superadmin/modules/page.tsx',
  'app/superadmin/tenants/[id]/modules/page.tsx',
  'app/superadmin/tenants/[id]/settings/page.tsx',
  'app/superadmin/tenants/page.tsx',
  'app/superadmin/users/page.tsx',
  'app/tenant/ai/layout.tsx',
  'app/tenant/ai/lead-scoring/page.tsx',
  'app/tenant/ai/page.tsx',
  'app/tenant/calendar/page.tsx',
  'app/tenant/settings/page.tsx',
  'components/lead-warming/campaign-builder.tsx',
  'components/superadmin/header.tsx',
  'components/superadmin/plan-offerings-panel.tsx',
  'components/superadmin/tenant-features-panel.tsx',
  'components/tenant/settings/settings-mobile-picker.tsx',
  'components/tenant/settings/settings-nav.tsx',
]

describe('mobile batch 17 (#4906)', () => {
  it('keeps the scoped UI chrome at or above the 10px text floor', () => {
    for (const path of FLOORED) {
      const source = read(path)
      expect(source, path).not.toMatch(/text-\[(8|9)px\]/)
      expect(source, path).toMatch(/text-\[10px\]/)
    }
  })

  it('leaves decorative mocks and keyboard glyphs alone', () => {
    // Not readable copy: marketing mock screenshots and kbd key caps may stay
    // tiny on purpose, so the sweep above must not have touched them.
    expect(read('components/marketing/mocks.tsx')).toMatch(/text-\[9px\]/)
    expect(read('components/shared/command-palette.tsx')).toMatch(/text-\[9px\]/)
  })
})
