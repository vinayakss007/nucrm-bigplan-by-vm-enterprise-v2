/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

// Form-field grids: one column at phone widths, two from sm: up. Counts are
// per file so a later edit cannot silently drop one back to 2-up on mobile.
// The profile settings page is converted too, but deliberately not pinned
// here: its existing panel-error suite owns it (that guard requires exactly
// one suite to claim each page).
const SCOPED: Array<[string, number]> = [
  ['app/portal/(protected)/tickets/page.tsx', 1],
  ['app/setup/SetupClient.tsx', 1],
  ['app/superadmin/settings/page.tsx', 6],
  ['app/superadmin/templates/[id]/page.tsx', 1],
  ['app/superadmin/tenants/[id]/roles/page.tsx', 1],
  ['app/tenant/settings/email/warmup/page.tsx', 1],
  ['app/tenant/settings/general/page.tsx', 2],
  ['app/tenant/settings/sla/page.tsx', 1],
  ['app/tenant/settings/tax/page.tsx', 2],
  ['components/lead-warming/campaign-builder.tsx', 1],
  ['components/shared/simple-lead-form.tsx', 1],
  ['components/tenant/call-logger.tsx', 1],
  ['components/tenant/deal-forecast.tsx', 1],
  ['components/tenant/deals-data-table.tsx', 1],
  ['components/tenant/deals-kanban.tsx', 1],
  ['components/tenant/meetings/meeting-form-dialog.tsx', 2],
  ['components/tenant/projects-data-table.tsx', 2],
  ['components/tenant/quick-add-deal.tsx', 1],
  ['components/tenant/sequence-step-fields.tsx', 1],
]

describe('mobile batch 15 (#4890)', () => {
  it('stacks scoped form-field grids to one column at phone widths', () => {
    for (const [path, expected] of SCOPED) {
      expect(count(read(path), 'grid-cols-1 sm:grid-cols-2'), path).toBe(expected)
    }
  })

  it('keeps deliberately 2-up chip/stat grids untouched', () => {
    // Compact toggles and read-only summary pairs are not form fields and stay
    // 2-up at every width.
    expect(count(read('components/lead-warming/campaign-builder.tsx'), 'grid grid-cols-2 gap-1.5')).toBe(1)
    expect(count(read('components/tenant/deal-forecast.tsx'), 'grid grid-cols-2 gap-4')).toBe(1)
    expect(count(read('app/tenant/settings/email/warmup/page.tsx'), 'grid grid-cols-2 gap-4')).toBe(1)
  })

  it('keeps long dialogs inside the viewport and scrollable', () => {
    const dialog = read('components/ui/dialog.tsx')
    expect(dialog).toContain('max-h-[calc(100dvh-2rem)]')
    expect(dialog).toContain('overflow-y-auto')
    expect(dialog).toContain('overscroll-contain')
  })
})
