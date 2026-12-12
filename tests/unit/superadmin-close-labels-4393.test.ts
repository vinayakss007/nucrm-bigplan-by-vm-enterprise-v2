/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')

/**
 * Quote/brace-aware scan for `<button …>` elements whose only child is an
 * `<X/>` icon. A naive `<button[^>]*>` regex stops at the `>` of an inline
 * `() =>` handler — exactly the shape these close buttons take — so the
 * opening-tag scan tracks quotes and `{}` depth.
 */
function unlabelledIconCloseButtons(source: string): number[] {
  const lines: number[] = []
  let i = 0
  while (true) {
    const start = source.indexOf('<button', i)
    if (start < 0) break
    let k = start
    let depth = 0
    let quote: string | null = null
    let escaped = false
    while (k < source.length) {
      const c = source[k]!
      if (quote) {
        if (escaped) escaped = false
        else if (c === '\\') escaped = true
        else if (c === quote) quote = null
      } else if (c === '"' || c === "'" || c === '`') quote = c
      else if (c === '{') depth += 1
      else if (c === '}') depth -= 1
      else if (c === '>' && depth === 0) break
      k += 1
    }
    const openTag = source.slice(start, k)
    const close = source.indexOf('</button>', k)
    if (close < 0) break
    const inner = source.slice(k + 1, close)
    if (/^\s*<X\b[^>]*\/>\s*$/.test(inner) && !openTag.includes('aria-label')) {
      lines.push(source.slice(0, start).split('\n').length)
    }
    i = close + '</button>'.length
  }
  return lines
}

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return tsxFiles(path)
    return entry.name.endsWith('.tsx') ? [path] : []
  })
}

describe('SuperAdmin modal close buttons have accessible names (#4393)', () => {
  it('names every SuperAdmin dialog close button the sweep found unlabelled', () => {
    const cases: Array<[string, string]> = [
      // #4488: migrated to Radix Dialog — its close carries the sr-only 'Close' name from ui/dialog.
      ['app/superadmin/backups/page.tsx', 'DialogContent'],
      ['app/superadmin/billing/page.tsx', 'aria-label="Close plan editor"'],
      // #4488: migrated to Radix Dialog — its close carries the sr-only 'Close' name from ui/dialog.
      ['app/superadmin/data-explorer/page.tsx', 'DialogContent'],
      ['app/superadmin/tenants/page.tsx', 'aria-label="Close tenant editor"'],
      ['app/superadmin/tenants/page.tsx', 'aria-label="Close new organization dialog"'],
      ['app/superadmin/tenants/page.tsx', 'aria-label="Close modules dialog"'],
      ['components/superadmin/plan-offerings-panel.tsx', 'aria-label="Close module offerings dialog"'],
      ['components/superadmin/tenant-features-panel.tsx', 'aria-label="Close feature overrides dialog"'],
    ]
    for (const [file, attribute] of cases) expect(read(file), file).toContain(attribute)
  })

  it('has no remaining unlabelled icon-only close button anywhere in the SuperAdmin trees', () => {
    const offenders: string[] = []
    for (const file of [...tsxFiles('app/superadmin'), ...tsxFiles('components/superadmin')]) {
      for (const line of unlabelledIconCloseButtons(readFileSync(file, 'utf8'))) {
        offenders.push(`${file}:${line}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
