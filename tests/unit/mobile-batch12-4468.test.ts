/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

// Remaining full-screen containers after batch 11 (#4463): public/marketing/
// shared standalone screens size to the dynamic viewport (100dvh), not 100vh
// which includes the area behind the mobile URL bar.
const SCOPED: Array<[string, number]> = [
  ['app/(marketing)/error.tsx', 1],
  ['app/(marketing)/layout.tsx', 1],
  ['app/(marketing)/loading.tsx', 1],
  ['app/api-docs/page.tsx', 1],
  ['app/dev/dashboard/page.tsx', 2],
  ['app/forms/public/[id]/page.tsx', 1],
  ['app/health/page.tsx', 2],
  ['app/lead-capture/page.tsx', 1],
  ['app/p/offers/[publicToken]/page.tsx', 4],
  ['app/p/sign/[token]/page.tsx', 4],
  ['app/portal/layout.tsx', 1],
  ['app/public/csat/[token]/page.tsx', 7],
  ['app/setup/SetupClient.tsx', 2],
  ['app/tenant/forms/public/[id]/page.tsx', 6],
  ['app/tenant/trial-expired/page.tsx', 1],
  ['app/test-js/test-js-client.tsx', 0], // #4496: prod branch (the min-h-dvh container) became a server notFound() gate
  ['components/shared/error-fallback.tsx', 1],
  ['components/shared/page-skeleton.tsx', 1],
]

describe('mobile batch 12 (#4468)', () => {
  it('uses min-h-dvh (not min-h-screen) on remaining public/marketing/shared full-screen containers', () => {
    for (const [path, expected] of SCOPED) {
      const source = read(path)
      expect(count(source, 'min-h-dvh'), path).toBe(expected)
      expect(source, path).not.toContain('min-h-screen')
    }
  })
})
