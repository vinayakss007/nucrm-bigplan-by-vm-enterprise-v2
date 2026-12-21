/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// #4489: icon-only triggers must carry an accessible name. Each of these files
// had at least one bare icon button; the scan below is the ratchet that keeps
// them named.
const FILES = [
  'app/tenant/inbox/page.tsx',
  'app/tenant/reports/custom/page.tsx',
  'app/tenant/settings/ai-auto-followup/page.tsx',
  'app/tenant/settings/backup/page.tsx',
  'app/tenant/settings/pipelines/page.tsx',
  'app/tenant/settings/webhooks/page.tsx',
  'app/tenant/tickets/page.tsx',
  'components/tenant/deal-detail-client.tsx',
  'components/tenant/email-builder/block-editor.tsx',
  'components/tenant/leads-client-new.tsx',
  'components/tenant/sequence-builder.tsx',
  'components/tenant/task-detail-client.tsx',
]

/**
 * Line numbers of `<button>`/`<Button>` elements whose content is only icons
 * and loaders and whose opening tag has no aria-label/aria-labelledby/title.
 * Expressions are treated as text only when they contain a string literal, so
 * `{saving ? 'Saving...' : 'Save'}` counts as a name but `{saving ? <Loader2/> : <Check/>}`
 * does not.
 */
function unnamedIconButtons(source: string): number[] {
  const blocks = source.matchAll(/<(button|Button)\b([^>]*)>([\s\S]*?)<\/\1>/g)
  const lines: number[] = []
  for (const match of blocks) {
    const [, , attrs, inner] = match
    if (/aria-label|aria-labelledby|title=/.test(attrs ?? '')) continue
    let text = (inner ?? '').replace(/<[^>]*>/g, '')
    text = text.replace(/\{[^{}]*\}/g, (expr) => (expr.includes('"') || expr.includes("'") ? 'x' : ''))
    if (/[A-Za-z0-9]/.test(text.trim())) continue
    lines.push(source.slice(0, match.index ?? 0).split('\n').length)
  }
  return lines
}

describe('named icon-only controls (#4489)', () => {
  it.each(FILES)('%s has no unnamed icon-only button', (path) => {
    expect(unnamedIconButtons(readFileSync(path, 'utf8'))).toEqual([])
  })
})
