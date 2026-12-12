/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1
// A bare `p-8` class token (not the `p-8` inside `sm:p-8`).
const bareP8 = (source: string) => [...source.matchAll(/(?:^|[\s"'(])p-8(?=$|[\s"')])/g)].length

// Batch 14 (#4478), follow-up to batch 9 (#4456): empty-state/dropzone
// containers go from bare p-8 (32px on every side) to p-6 sm:p-8 — 24px on
// phones, unchanged from sm: up. [file, converted count, bare p-8 left behind]
// reports/page keeps one bare p-8: the transient "Generating report…"
// loading placeholder, same leave-alone rationale as loader wrappers.
const CASES: Array<[string, number, number]> = [
  ['app/offline/page.tsx', 1, 0],
  ['app/superadmin/billing/dunning/page.tsx', 1, 0],
  ['app/superadmin/tenants/[id]/page.tsx', 1, 0],
  ['app/superadmin/tenants/[id]/roles/page.tsx', 1, 0],
  ['app/superadmin/users/[id]/page.tsx', 1, 0],
  ['app/tenant/ai/lead-warming/page.tsx', 2, 0],
  ['app/tenant/documents/page.tsx', 1, 0],
  ['app/tenant/settings/import-export/page.tsx', 1, 0],
  ['app/tenant/settings/rbac/page.tsx', 3, 0],
  ['app/tenant/follow-ups/page.tsx', 1, 0],
  ['app/tenant/reports/page.tsx', 1, 1],
  ['app/tenant/reports/funnel/page.tsx', 1, 0],
  ['app/tenant/services/page.tsx', 1, 0],
  ['app/tenant/settings/ai-templates/page.tsx', 1, 0],
]

describe('mobile batch 14 (#4478)', () => {
  it('pads scoped empty/dropzone containers p-6 sm:p-8 instead of bare p-8', () => {
    for (const [path, converted, bare] of CASES) {
      const source = read(path)
      expect(count(source, 'p-6 sm:p-8'), path).toBe(converted)
      expect(bareP8(source), path).toBe(bare)
    }
  })
})
