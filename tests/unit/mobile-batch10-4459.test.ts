/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

describe('mobile batch 10 (#4459)', () => {
  it('keeps global overflow guards so media/controls/pre/tables cannot force page scroll', () => {
    const globals = read('app/globals.css')
    // (input/select/textarea min-width:0 is pinned by batch 4, #4449.)
    expect(globals).toContain('html, body { max-width: 100%; overflow-x: clip; }')
    expect(globals).toContain('img { max-width: 100%; height: auto; }')
    expect(globals).toContain('video, canvas { max-width: 100%; }')
    expect(globals).toContain('input, select, textarea, button { max-width: 100%; }')
    expect(globals).toContain('pre { max-width: 100%; overflow-x: auto; }')
    expect(globals).toContain('table { max-width: 100%; }')
  })

  it('wraps long unbroken strings on small screens instead of a page-wide scrollbar', () => {
    const globals = read('app/globals.css')
    const mobileBlock = globals.slice(globals.indexOf('@media (max-width: 640px)'))
    expect(mobileBlock).toContain('html { font-size: 100%; }')
    expect(mobileBlock).toContain('h1, h2, h3, h4, h5, h6, p, li, td, th { overflow-wrap: break-word; }')
  })

  it('shrinks portal header brand safely at phone widths', () => {
    const source = read('components/portal/portal-header.tsx')
    expect(source).toContain('flex items-center px-4 sm:px-6 bg-card sticky')
    expect(source).toContain('flex items-center gap-2.5 min-w-0 shrink-0')
    expect(source).toContain('<span className="font-bold text-sm whitespace-nowrap">Customer Portal</span>')
  })

  it('shrinks superadmin header groups safely at phone widths', () => {
    const source = read('components/superadmin/header.tsx')
    expect(source).toContain('justify-between px-3 sm:px-5 shrink-0')
    expect(source).toContain('flex items-center gap-3 sm:gap-4 min-w-0')
    expect(source).toContain('<div className="flex items-center gap-3 shrink-0">')
    expect(source).toContain("'hidden sm:block w-3 h-3 text-muted-foreground transition-transform'")
  })
})
