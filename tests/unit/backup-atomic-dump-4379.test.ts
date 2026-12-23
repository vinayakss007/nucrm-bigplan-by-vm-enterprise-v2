/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SCRIPT = readFileSync(join(process.cwd(), 'deploy/scripts/backup.sh'), 'utf8')

describe('a dump is atomic and readable before it counts as a backup (#4379)', () => {
  it('writes under a hidden .partial name, not the final backup name', () => {
    expect(SCRIPT).toContain('local partial="${BACKUP_DIR}/.${BACKUP_FILE}.partial"')
    expect(SCRIPT).toContain('> "$partial"')
    // The final name appears only in the rename, never as a redirect target.
    expect(SCRIPT).not.toContain('> "${BACKUP_DIR}/${BACKUP_FILE}"')
  })

  it('renames only after pg_dump succeeded', () => {
    const dumpIdx = SCRIPT.indexOf('pg_dump_run --format=custom')
    const mvIdx = SCRIPT.indexOf('mv "$partial" "${BACKUP_DIR}/${BACKUP_FILE}"')
    expect(dumpIdx).toBeGreaterThanOrEqual(0)
    expect(mvIdx).toBeGreaterThan(dumpIdx)
  })

  it('reads the archive TOC back before accepting the dump', () => {
    const listIdx = SCRIPT.indexOf('pg_restore_run --list < "$partial"')
    const mvIdx = SCRIPT.indexOf('mv "$partial" "${BACKUP_DIR}/${BACKUP_FILE}"')
    expect(listIdx).toBeGreaterThanOrEqual(0)
    expect(listIdx).toBeLessThan(mvIdx)
    expect(SCRIPT).toContain('unreadable archive')
  })

  it('removes the partial on any exit, so a killed dump never becomes the newest backup', () => {
    expect(SCRIPT).toContain("trap 'if [[ -n \"${PARTIAL_FILE:-}\" ]]; then rm -f \"$PARTIAL_FILE\"; fi' EXIT")
    // cleanup_old only matches completed dumps, not the hidden partial.
    expect(SCRIPT).toContain('nucrm_backup_*.dump')
  })
})
