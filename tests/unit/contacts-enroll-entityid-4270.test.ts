// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4270 (enroll): `contacts/[id]/enroll` (POST + DELETE) `isEntityId` guard
 * before SQL. `enroll/route.ts` is register-cited at `:148`; we re-pinned
 * `docs/infra/PREPROD-ISSUE-REGISTER.md` `enroll/route.ts:145` -> `:148`
 * (+3 lines: import + 2 guards). `guard:coords` + `register-*` verified.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const F = join(process.cwd(), 'app/api/tenant/contacts/[id]/enroll/route.ts')

describe('#4270 contacts/[id]/enroll guard id with isEntityId before querying', () => {
  const src = readFileSync(F, 'utf8')
  it('imports isEntityId and returns 404 for malformed id (POST + DELETE)', () => {
    expect(src).toMatch(/import\s*\{\s*isEntityId\s*\}\s*from\s*'@\/lib\/id'/)
    const re = /if\s*\(!isEntityId\(contactId\)\)\s*return NextResponse\.json\(\{\s*error:\s*'Not found'\s*\},\s*\{\s*status:\s*404\s*\}\)/g
    expect((src.match(re) ?? []).length).toBe(2)
    expect(src).toContain('export const POST = withApiRoute')
    expect(src).toContain('export const DELETE = withApiRoute')
  })
  it('register still points at cancelledEnrollments (re-pinned :145 -> :148)', () => {
    const lines = src.split('\n')
    expect(lines[147]).toMatch(/cancelledEnrollments\s*=\s*await db\.transaction/) // 1-based :148
    const reg = readFileSync(join(process.cwd(), 'docs/infra/PREPROD-ISSUE-REGISTER.md'), 'utf8')
    expect(reg).toContain('enroll/route.ts:148')
    expect(reg).not.toContain('enroll/route.ts:145')
  })
})
