/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

// Standalone first-screen pages: centered content must size to the dynamic
// viewport (100dvh), not 100vh which includes the area behind the mobile
// URL bar.
const SCOPED: Array<[string, number]> = [
  ['app/auth/login/page.tsx', 1],
  ['app/auth/login/login-form.tsx', 1],
  ['app/auth/signup/page.tsx', 1],
  ['app/auth/forgot-password/page.tsx', 1],
  ['app/auth/reset-password/page.tsx', 3],
  ['app/auth/verify-email/page.tsx', 2],
  ['app/auth/invite/page.tsx', 4],
  ['app/auth/no-workspace/page.tsx', 1],
  ['app/portal/login/page.tsx', 2],
  ['app/offline/page.tsx', 1],
  ['app/not-found.tsx', 1],
  ['app/error.tsx', 1],
]

describe('mobile batch 11 (#4463)', () => {
  it('uses min-h-dvh (not min-h-screen) on standalone auth/entry screens', () => {
    for (const [path, expected] of SCOPED) {
      const source = read(path)
      expect(count(source, 'min-h-dvh'), path).toBe(expected)
      expect(source, path).not.toContain('min-h-screen')
    }
  })
})
