/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { shouldPauseSequences } from '@/lib/email-sync/sync'

describe('pausing a drip when a synced email arrives (#4621)', () => {
  const base = {
    direction: 'inbound' as const,
    isNewMessage: true,
    contactId: 'contact-1',
    mailboxKnown: true,
  }

  it('pauses on a new inbound message from a known contact', () => {
    expect(shouldPauseSequences(base)).toBe(true)
  })

  it('never pauses on outbound mail, a re-sync, an unknown sender or an unknown mailbox', () => {
    expect(shouldPauseSequences({ ...base, direction: 'outbound' })).toBe(false)
    expect(shouldPauseSequences({ ...base, isNewMessage: false })).toBe(false)
    expect(shouldPauseSequences({ ...base, contactId: null })).toBe(false)
    // directionFor() answers "inbound" for everything when the mailbox is unknown,
    // so a sent mail would otherwise pause its own sequence.
    expect(shouldPauseSequences({ ...base, mailboxKnown: false })).toBe(false)
  })

  it('is wired to a tenant-scoped, active-only pause', () => {
    const source = readFileSync('lib/email-sync/sync.ts', 'utf8')
    const block = source.slice(source.indexOf('shouldPauseSequences({ direction'))
    expect(block).toContain("status: 'paused'")
    expect(block).toContain('withTenantContext(tenantId, NO_USER_SENTINEL')
    expect(block).toContain('eq(sequenceEnrollments.tenantId, tenantId)')
    expect(block).toContain("eq(sequenceEnrollments.status, 'active')")
  })
})
