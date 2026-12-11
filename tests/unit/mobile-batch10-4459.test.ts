/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const sliceBetween = (source: string, from: string, to: string) =>
  source.slice(source.indexOf(from), source.indexOf(to))

describe('mobile batch 10 (#4459)', () => {
  it('keeps the base-layer overflow guards that stop media and controls forcing page width', () => {
    const globals = read('app/globals.css')
    const base = sliceBetween(globals, '@layer base {', '@media (max-width: 640px)')
    expect(base).not.toBe('')

    expect(base).toContain('html, body { max-width: 100%; overflow-x: clip; }')
    expect(base).toContain('img { max-width: 100%; height: auto; }')
    expect(base).toContain('video, canvas { max-width: 100%; }')
    expect(base).toContain('input, select, textarea, button { max-width: 100%; }')
    expect(base).toContain('pre { max-width: 100%; overflow-x: auto; }')
    expect(base).toContain('table { max-width: 100%; }')
  })

  it('wraps long unbroken strings on small screens instead of forcing horizontal scroll', () => {
    const globals = read('app/globals.css')
    const mobile = sliceBetween(
      globals,
      '@media (max-width: 640px)',
      'input, select, textarea { font-size: 16px !important; }',
    )
    expect(mobile).not.toBe('')

    expect(mobile).toContain('html { font-size: 100%; }')
    expect(mobile).toContain('h1, h2, h3, h4, h5, h6, p, li, td, th { overflow-wrap: break-word; }')
  })

  it('keeps the portal brand from squeezing the header at phone widths', () => {
    const source = read('components/portal/portal-header.tsx')

    expect(source).toContain(
      '<header className="h-14 border-b border-border flex items-center px-4 sm:px-6 bg-card sticky top-0 z-40">',
    )
    expect(source).toContain('<Link href="/portal" className="flex items-center gap-2.5 min-w-0 shrink-0">')
    expect(source).toContain('<span className="font-bold text-sm whitespace-nowrap">Customer Portal</span>')
  })

  it('keeps both SuperAdmin header groups from squeezing each other at phone widths', () => {
    const source = read('components/superadmin/header.tsx')

    expect(source).toContain(
      '<header className="h-14 border-b border-border bg-card flex items-center justify-between px-3 sm:px-5 shrink-0">',
    )
    // Left group can shrink; right group (health, exit, profile) cannot.
    expect(source).toContain('<div className="flex items-center gap-3 sm:gap-4 min-w-0">')
    expect(source).toContain('<div className="flex items-center gap-3 shrink-0">')
    // Profile chevron joins the hidden-on-mobile profile text instead of crowding the row.
    expect(source).toContain("'hidden sm:block w-3 h-3 text-muted-foreground transition-transform'")
  })
})
