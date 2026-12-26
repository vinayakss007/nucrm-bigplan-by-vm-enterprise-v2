/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

// Labeled form-field grids: one column at phone widths, two from sm: up.
// Counts are per file (totals, including any grid that was already
// mobile-first), so a later edit cannot silently drop one back to 2-up.
const SCOPED: Array<[string, number]> = [
  ['app/tenant/automation/page.tsx', 1],
  ['app/tenant/automation/sequences/page.tsx', 1],
  ['app/tenant/email-templates/page.tsx', 1],
  // 2 = the labeled field grid + the submission data grid added by 7dc4a10dd
  // (base is grid-cols-1, so it stacks at phone widths like the field grid).
  ['app/tenant/forms/page.tsx', 2],
  ['app/tenant/kb/[id]/kb-article-client.tsx', 1],
  ['app/tenant/kb/page.tsx', 1],
  ['app/tenant/products/page.tsx', 2],
  ['app/tenant/reports/scheduled/page.tsx', 1],
  ['app/tenant/services/page.tsx', 6],
  ['app/tenant/settings/assignment-rules/page.tsx', 1],
  ['app/tenant/settings/backup/page.tsx', 2],
  ['app/tenant/settings/canned-responses/page.tsx', 1],
  ['app/tenant/settings/custom-fields/page.tsx', 3],
  ['app/tenant/settings/hierarchy/page.tsx', 1],
  ['app/tenant/settings/lead-scoring/page.tsx', 1],
  ['app/tenant/settings/roles/page.tsx', 1],
  ['app/tenant/settings/territories/page.tsx', 1],
  ['app/tenant/tickets/page.tsx', 1],
  ['components/tenant/companies-data-table.tsx', 1],
  ['components/tenant/company-detail-actions.tsx', 2],
  ['components/tenant/contact-detail-client.tsx', 1],
  ['components/tenant/contacts-client.tsx', 2],
  ['components/tenant/deal-detail-client.tsx', 2],
  ['components/tenant/lead-detail-client.tsx', 3],
  ['components/tenant/leads-client-new.tsx', 3],
  ['components/tenant/settings/team-client.tsx', 2],
  ['components/tenant/tasks-data-table.tsx', 1],
]

describe('mobile batch 16 (#4898)', () => {
  it('stacks labeled form grids to one column at phone widths', () => {
    for (const [path, expected] of SCOPED) {
      expect(count(read(path), 'grid-cols-1 sm:grid-cols-2'), path).toBe(expected)
    }
  })

  it('leaves breakpointed stat rows and compact control pairs alone', () => {
    // An order shipping-address row already declares sm:grid-cols-4; its base
    // 2-up is deliberate.
    expect(read('app/tenant/orders/[id]/page.tsx')).toContain('grid grid-cols-2 sm:grid-cols-4')
    // Email-builder style controls are compact pairs, not labeled fields.
    expect(count(read('components/tenant/email-builder/block-editor.tsx'), 'grid grid-cols-2')).toBeGreaterThan(0)
  })
})
