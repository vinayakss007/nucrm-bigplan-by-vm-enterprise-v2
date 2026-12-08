/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4301: `app/api/super-admin/<x>` was a 31-line stub returning
 * `{ data: [], total: 0 }` + 200, indistinguishable from an empty platform,
 * while `app/api/superadmin/<x>` serves real data. Re-export real `GET`.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const NAMES = ['announcements','backups','errors','health','modules','monitoring','plans','revenue','settings','stats','templates','tickets','usage','users']
const ROOT = process.cwd()

describe('#4301 /api/super-admin/* re-wired to real /api/superadmin/*', () => {
  for (const n of NAMES) {
    it(`super-admin/${n} re-exports GET from superadmin/${n}`, () => {
      const stub = join(ROOT, `app/api/super-admin/${n}/route.ts`)
      const real = join(ROOT, `app/api/superadmin/${n}/route.ts`)
      expect(existsSync(real)).toBe(true)
      const src = readFileSync(stub, 'utf8')
      expect(src).toContain(`export { GET } from '@/app/api/superadmin/${n}/route'`)
      // (comment prose may mention the old body; check no actual return of it)
      expect(src).not.toMatch(/NextResponse\.json\(\{ data: \[\], total: 0 \}\)/)
      expect(readFileSync(real, 'utf8')).toMatch(/export const GET = withApiRoute/)
    })
  }
})
