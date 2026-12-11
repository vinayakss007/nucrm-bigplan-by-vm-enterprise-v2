/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

// Pill tab bars that previously were bare `w-fit` with no wrap/scroll: at
// phone widths their buttons exceeded the viewport. The bar still hugs its
// content when it fits (w-fit retained) but is capped and scrolls when not.
const CASES: Array<[string, string, string]> = [
  [
    'app/superadmin/backups/page.tsx',
    'flex gap-1 bg-gray-900 p-1 rounded-lg w-fit max-w-full overflow-x-auto',
    'px-4 py-2 rounded-md text-sm font-medium flex items-center gap-2 transition-colors shrink-0 whitespace-nowrap',
  ],
  [
    'app/superadmin/token-control/page.tsx',
    'flex gap-1 bg-gray-900 p-1 rounded-lg w-fit max-w-full overflow-x-auto',
    'px-4 py-2 rounded-md text-sm font-medium flex items-center gap-2 transition-colors shrink-0 whitespace-nowrap',
  ],
  [
    'app/tenant/automation/page.tsx',
    'flex gap-1 p-1 bg-muted rounded-xl w-fit max-w-full overflow-x-auto',
    'px-4 py-2 rounded-lg text-sm font-medium transition-all shrink-0 whitespace-nowrap',
  ],
  [
    'app/tenant/settings/custom-fields/page.tsx',
    'flex gap-1 bg-gray-900 p-1 rounded-lg w-fit max-w-full overflow-x-auto',
    'px-4 py-2 rounded-md text-sm font-medium flex items-center gap-2 transition-colors shrink-0 whitespace-nowrap',
  ],
  [
    'app/tenant/trash/page.tsx',
    'flex rounded-xl border border-border bg-muted/20 p-1 w-fit max-w-full overflow-x-auto gap-0.5',
    'px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors shrink-0 whitespace-nowrap',
  ],
]

describe('mobile batch 13 (#4473)', () => {
  it('caps + scrolls overflowing pill tab bars with shrink-0 buttons', () => {
    for (const [path, bar, button] of CASES) {
      const source = read(path)
      expect(count(source, bar), path).toBe(1)
      expect(count(source, button), path).toBe(1)
    }
  })
})
