/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')

/**
 * Quote/brace-aware scan for `<button …>` elements with no accessible name:
 * no `aria-label`/`title=` and no rendered text — only icon components
 * (directly, or via expressions containing JSX). Expressions rendering a
 * value (`{t.owner_email}`) or a conditional string label the button, as
 * does any bare text child. A naive `<button[^>]*>` regex stops at the `>`
 * of inline `() =>` handlers, so the opening-tag scan tracks quotes/depth.
 */
function unlabelledIconButtons(source: string): number[] {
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
    i = close + '</button>'.length

    if (openTag.includes('aria-label') || openTag.includes('title=')) continue
    // Conditional string content (`{saving ? 'Saving…' : 'Save'}`) is a name.
    if (/\{[^}]*'[^']*[A-Za-z][^']*'/.test(inner) || /\{[^}]*"[^"]*[A-Za-z][^"]*"/.test(inner)) continue
    const exprs = [...inner.matchAll(/\{([\s\S]*?)\}/g)].map((m) => m[1]!)
    // An expression with no JSX in it renders a value as the button's text.
    if (exprs.some((e) => !e.includes('<'))) continue
    const text = inner.replace(/<[^>]*>/g, '').replace(/\{[\s\S]*?\}/g, '').trim()
    if (text) continue
    const cleaned = inner.replace(/\{[\s\S]*?\}/g, '').trim()
    const iconOnly =
      cleaned === '' ||
      /^((<([A-Z][A-Za-z0-9]*|svg|img)\b[^>]*(\/>|>([\s\S]*?)<\/\2>))(?=\s*<|\s*$)\s*)+$/.test(cleaned)
    // `<X/>`-only close buttons are ratcheted by superadmin-close-labels-4393
    // (#4470); excluding them here keeps each PR green in any merge order.
    const onlyXClose = /^<X\b[^>]*\/>$/.test(cleaned)
    if (iconOnly && !onlyXClose) lines.push(source.slice(0, start).split('\n').length)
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

describe('SuperAdmin icon-only buttons have accessible names (#4393)', () => {
  it('names every icon-only action button the sweep found unlabelled', () => {
    const cases: Array<[string, string]> = [
      ['app/superadmin/announcements/page.tsx', 'Delete announcement ${a.title}'],
      ['app/superadmin/backups/page.tsx', 'aria-label="Refresh backups"'],
      ['app/superadmin/backups/page.tsx', 'aria-label="Refresh deleted data"'],
      ['app/superadmin/billing/page.tsx', 'Edit plan ${plan.name}'],
      ['app/superadmin/data-explorer/page.tsx', 'Copy email ${item.email}'],
      ['app/superadmin/errors/page.tsx', 'aria-label="Refresh error logs"'],
      ['app/superadmin/selective-restore/page.tsx', 'aria-label="Delete backup"'],
      ['app/superadmin/templates/[id]/page.tsx', 'Remove field ${'],
      ['app/superadmin/templates/[id]/page.tsx', 'Remove pipeline ${'],
      ['app/superadmin/templates/[id]/page.tsx', 'aria-label="Move stage up"'],
      ['app/superadmin/templates/[id]/page.tsx', 'aria-label="Move stage down"'],
      ['app/superadmin/templates/[id]/page.tsx', 'Remove stage ${'],
      ['app/superadmin/templates/[id]/page.tsx', 'Remove automation ${'],
      ['app/superadmin/tenants/[id]/modules/page.tsx', 'aria-label="Back to tenants"'],
      ['app/superadmin/tenants/[id]/modules/page.tsx', 'aria-label="Refresh modules"'],
      ['app/superadmin/tenants/[id]/roles/page.tsx', 'Delete role ${role.name}'],
      ['app/superadmin/tenants/page.tsx', 'aria-label="Refresh tenants"'],
      ['app/superadmin/usage/page.tsx', 'aria-label="Refresh usage data"'],
      ['components/superadmin/audit-log-client.tsx', 'aria-label="Previous page"'],
      ['components/superadmin/audit-log-client.tsx', 'aria-label="Next page"'],
    ]
    for (const [file, attribute] of cases) expect(read(file), file).toContain(attribute)
    // Both data-explorer copy buttons (contacts + users rows) carry the label.
    expect(read('app/superadmin/data-explorer/page.tsx').split('Copy email ${item.email}').length - 1).toBe(2)
  })

  it('has no remaining unlabelled icon-only button in the SuperAdmin trees', () => {
    const offenders: string[] = []
    for (const file of [...tsxFiles('app/superadmin'), ...tsxFiles('components/superadmin')]) {
      for (const line of unlabelledIconButtons(readFileSync(file, 'utf8'))) {
        offenders.push(`${file}:${line}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
