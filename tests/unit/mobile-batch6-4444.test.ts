/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

describe('mobile batch 6 (#4444)', () => {
  it('uses phone-friendly horizontal padding on SuperAdmin modal headers', () => {
    // Headers are px-4 at phone widths, restoring px-6 from sm: up.
    const cases: Array<[string, number]> = [
      ['app/superadmin/billing/page.tsx', 1],
      ['app/superadmin/tenants/page.tsx', 2],
      ['app/superadmin/users/page.tsx', 1],
    ]
    for (const [path, expected] of cases) {
      const source = read(path)
      expect(count(source, 'justify-between px-4 sm:px-6 py-4'), path).toBe(expected)
      expect(source, path).not.toContain('justify-between px-6 py-4')
    }
  })

  it('gives every previously dimensionless next/image explicit width/height', () => {
    // Public form logo (rendered h-12), favicon preview (64px box),
    // 2FA QR code (w-48/h-48 = 192px), branded header logo (h-8).
    expect(read('app/forms/public/[id]/page.tsx')).toContain(
      '<Image src={form.logo_url} alt={form.tenant_name} width={200} height={48}',
    )
    expect(read('app/tenant/settings/general/page.tsx')).toContain('alt="Favicon" width={64} height={64}')
    expect(read('app/tenant/settings/security/page.tsx')).toContain(
      'alt="QR Code for 2FA setup" width={192} height={192}',
    )
    const branded = read('components/shared/branded-header.tsx')
    const image = branded.slice(branded.indexOf('<Image'), branded.indexOf('className="h-8 w-auto"'))
    expect(image).toContain('width={120}')
    expect(image).toContain('height={32}')
  })
})
