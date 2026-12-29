/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('#5061: tenantId never leaves plugins, services and chat APIs', () => {
  for (const file of ['app/api/tenant/plugins/route.ts', 'app/api/tenant/plugins/[id]/route.ts']) {
    it(`${file} does not put tenantId in the hand-built response`, () => {
      expect(read(file)).not.toMatch(/^\s*tenantId:\s*p(lugin)?\.tenantId/m);
    });
  }

  const cases: [string, number][] = [
    ['app/api/tenant/services/[id]/route.ts', 2],
    ['app/api/tenant/chat/route.ts', 2],
  ];
  for (const [file, minUses] of cases) {
    it(`${file} strips tenantId from row responses`, () => {
      const src = read(file);
      expect(src).toMatch(/from '@\/lib\/api\/strip-tenant-id'/);
      expect(src.match(/stripTenantId(Many)?\(/g)?.length ?? 0).toBeGreaterThanOrEqual(minUses);
      expect(src).not.toMatch(/NextResponse\.json\(\{ (service|data: session|data) \}/);
    });
  }
});
