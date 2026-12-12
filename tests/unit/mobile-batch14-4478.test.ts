/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

// Empty-state/dropzone containers: 24px padding at phone widths instead of
// a bare p-8 (32px) on all sides; unchanged from sm: up.
const SCOPED: Array<[string, number]> = [
  ['app/offline/page.tsx', 1],
  ['app/superadmin/billing/dunning/page.tsx', 1],
  ['app/superadmin/tenants/[id]/page.tsx', 1],
  ['app/superadmin/tenants/[id]/roles/page.tsx', 1],
  ['app/superadmin/users/[id]/page.tsx', 1],
  ['app/tenant/ai/lead-warming/page.tsx', 2],
  ['app/tenant/documents/page.tsx', 1],
  ['app/tenant/follow-ups/page.tsx', 1],
  ['app/tenant/reports/funnel/page.tsx', 1],
  ['app/tenant/reports/page.tsx', 2],
  ['app/tenant/services/page.tsx', 1],
  ['app/tenant/settings/ai-templates/page.tsx', 1],
  ['app/tenant/settings/import-export/page.tsx', 1],
  ['app/tenant/settings/rbac/page.tsx', 3],
]

describe('mobile batch 14 (#4478)', () => {
  it('uses p-6 sm:p-8 on scoped empty/dropzone states (no bare p-8 left)', () => {
    for (const [path, expected] of SCOPED) {
      const source = read(path)
      expect(count(source, 'p-6 sm:p-8'), path).toBe(expected)
    }
  })
})
