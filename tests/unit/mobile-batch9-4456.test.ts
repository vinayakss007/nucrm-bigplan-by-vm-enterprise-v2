/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

describe('mobile batch 9 (#4456)', () => {
  it('uses 100dvh for the last full-screen containers (login-simple, global-error)', () => {
    for (const path of ['app/auth/login-simple/page.tsx', 'app/global-error.tsx']) {
      const source = read(path)
      expect(source, path).toContain("'100dvh'")
      expect(source, path).not.toContain("'100vh'")
    }
  })

  it('keeps app shells on 100dvh layouts instead of calc(100vh-…)', () => {
    const cases: Array<[string, string]> = [
      ['app/tenant/ai/layout.tsx', 'min-h-[calc(100dvh-3.5rem)]'],
      ['app/tenant/settings/layout.tsx', 'min-h-[calc(100dvh-3.5rem)]'],
      ['components/tenant/settings/settings-nav.tsx', 'lg:h-[calc(100dvh-3.5rem)]'],
      ['app/tenant/chat/page.tsx', 'md:h-[calc(100dvh-14rem)]'],
      ['app/tenant/chat/loading.tsx', 'h-[calc(100dvh-12rem)]'],
      ['app/superadmin/logs/error.tsx', 'h-[calc(100dvh-12rem)]'],
      ['app/tenant/forms/builder/page.tsx', 'h-[calc(100dvh-4rem)]'],
      ['app/tenant/automation/builder/page.tsx', 'h-[calc(100dvh-4rem)]'],
      ['components/marketing/site-header.tsx', 'max-h-[calc(100dvh-64px)]'],
    ]
    for (const [path, needle] of cases) {
      expect(read(path), path).toContain(needle)
    }
  })

  it('keeps dropzone/empty-state padding responsive (p-6 at phones, larger from sm:)', () => {
    const cases: Array<[string, string, number]> = [
      ['app/superadmin/selective-restore/page.tsx', 'p-6 sm:p-12', 1],
      ['components/tenant/sequence-builder.tsx', 'p-6 sm:p-12', 1],
      ['components/tenant/sequences-client.tsx', 'p-6 sm:p-12', 1],
      ['app/tenant/approvals/page.tsx', 'p-6 sm:p-12', 2],
      ['app/tenant/settings/at-risk-rules/page.tsx', 'p-6 sm:p-12', 1],
      ['components/marketing/contact-form.tsx', 'p-6 sm:p-10', 1],
      ['components/tenant/import-modal.tsx', 'p-6 sm:p-10', 1],
      ['components/tenant/lead-import-modal.tsx', 'p-6 sm:p-10', 1],
      ['app/tenant/settings/page.tsx', 'p-6 sm:p-10', 1],
      ['app/tenant/forms/builder/page.tsx', 'p-4 sm:p-8', 3],
    ]
    for (const [path, needle, expected] of cases) {
      expect(count(read(path), needle), path).toBe(expected)
    }
  })

  it('scrolls lead-warming tabs horizontally with shrink-0 buttons', () => {
    const source = read('app/tenant/ai/lead-warming/page.tsx')
    expect(source).toContain('flex gap-1 border-b border-border overflow-x-auto')
    expect(count(source, 'shrink-0 whitespace-nowrap')).toBe(2)
  })
})
