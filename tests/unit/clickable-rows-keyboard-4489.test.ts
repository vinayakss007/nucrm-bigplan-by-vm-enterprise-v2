/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

describe('clickable rows are keyboard operable (#4489)', () => {
  it('the audit row is focusable only when it has detail, and expands from the keyboard', () => {
    const source = read('components/tenant/settings/audit-client.tsx')
    expect(source).toContain("role={hasDetail ? 'button' : undefined} tabIndex={hasDetail ? 0 : undefined} aria-expanded={hasDetail ? isOpen : undefined}")
    expect(source).toContain("if (hasDetail && (ev.key === 'Enter' || ev.key === ' '))")
  })

  it('the contacts table row navigates from the keyboard like its mobile card', () => {
    const source = read('components/tenant/contacts-client.tsx')
    expect(source).toContain("tabIndex={0} onClick={()=>router.push(`/tenant/contacts/${c['id']}`)} onKeyDown=")
    // A nested checkbox owns Space; the row must not navigate from it.
    expect(source).toContain('if(e.target!==e.currentTarget)return;')
  })

  it('an email-builder block can be selected from the keyboard', () => {
    const source = read('components/tenant/email-builder/block-renderer.tsx')
    expect(source).toContain('tabIndex={0}')
    expect(source).toContain('if (e.target !== e.currentTarget) return;')
  })
})
