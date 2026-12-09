// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/** Mobile + desktop sidebars render hidden `<Link>`s for ~60 items; don't prefetch them all. */
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

describe('sidebar prefetch', () => {
  for (const p of ['components/tenant/layout/sidebar.tsx','components/superadmin/sidebar.tsx','components/marketing/site-header.tsx','components/tenant/settings/settings-mobile-picker.tsx']) {
    it(`${p}: <Link prefetch={false}> on menu links`, () => {
      const s=readFileSync(p,'utf8'); const n=(s.match(/<Link\b[^>]*prefetch=\{false\}/g)??[]).length
      expect(n).toBeGreaterThan(0)
    })
  }
})
