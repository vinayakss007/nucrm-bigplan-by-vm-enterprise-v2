// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4270: `contacts/[id]/...` subroutes must apply the `isEntityId` guard that
 * `contacts/[id]/route.ts`, `notes`, `timeline` already use, instead of relying
 * only on `clientErrorFromDbCode` (`22P02`→404/400, #2131) as a safety net.
 * Malformed (non-UUID / non-structured) `id` -> 404 **before** any SQL, so no
 * `invalid input syntax for type uuid` / `Failed query` reaches `[api]`, and
 * `concurrencyGuardAsync` (`!id`/`!expectedUpdatedAt` no-op) isn't the only
 * thing standing between a probe and `eq(...id, id)`.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const BASE = join(process.cwd(), 'app/api/tenant/contacts/[id]')

// [file, exported methods, id expression guarded]
const CASES: Array<[string, string[]]> = [
  ['status/route.ts', ['PATCH']],
  ['enrich/route.ts', ['POST']],
  ['leads/route.ts', ['GET']],
  ['lifecycle/route.ts', ['POST', 'GET']],
]

describe('#4270 contacts/[id]/* subroutes guard id with isEntityId before querying', () => {
  for (const [file, methods] of CASES) {
    it(`${file} imports isEntityId and returns 404 for a malformed id`, () => {
      const src = readFileSync(join(BASE, file), 'utf8')
      expect(src).toMatch(/import\s*\{\s*isEntityId\s*\}\s*from\s*'@\/lib\/id'/)
      expect(src).toMatch(/if\s*\(!isEntityId\([^)]+\)\)\s*return NextResponse\.json\(\{\s*error:\s*'Not found'\s*\},\s*\{\s*status:\s*404\s*\}\)/)
      for (const m of methods) expect(src).toContain(`export const ${m} = withApiRoute`)
      // guard appears before any `eq(` query on this id
      const guardIdx = src.search(/if\s*\(!isEntityId\(/)
      const queryIdx = src.search(/eq\(\s*(contacts|leads)\.(id|contactId)/)
      expect(guardIdx).toBeGreaterThanOrEqual(0)
      if (queryIdx >= 0) expect(guardIdx).toBeLessThan(queryIdx)
    })
  }

  it('malformed id `test` is not an entity id (would otherwise hit Postgres uuid cast)', async () => {
    const { isEntityId, isUuid } = await import('@/lib/id')
    expect(isUuid('test')).toBe(false)
    expect(isEntityId('test')).toBe(false)
    expect(isEntityId('not-a-uuid')).toBe(false)
    expect(isEntityId('00000000-0000-0000-0000-000000000000')).toBe(true)
  })

  it('does not regress already-guarded siblings', () => {
    for (const f of ['notes/route.ts', 'timeline/route.ts']) {
      expect(readFileSync(join(BASE, f), 'utf8')).toContain('isEntityId')
    }
  })
})
