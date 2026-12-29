/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('#5061: tenantId never leaves orders, contracts and follow-ups APIs', () => {
  it('stripTenantId drops the tenant key and keeps every other column', () => {
    const row = { id: 's1', tenantId: 't1', status: 'active', amount: 10 };
    expect(stripTenantId(row)).toEqual({ id: 's1', status: 'active', amount: 10 });
    expect(stripTenantId(null)).toBeNull();
    expect(stripTenantIdMany([row, { ...row, id: 's2' }]).every((r) => !('tenantId' in r))).toBe(true);
    expect(stripTenantIdMany(null)).toEqual([]);
  });

  // Every handler in these routes that responds with a DB row routes it through the helper.
  const cases: [string, number][] = [
    ['app/api/tenant/orders/route.ts', 2],
    ['app/api/tenant/contracts/route.ts', 2],
    ['app/api/tenant/follow-ups/route.ts', 1],
  ];
  for (const [file, minUses] of cases) {
    it(`${file} strips tenantId from row responses`, () => {
      const src = read(file);
      expect(src).toMatch(/from '@\/lib\/api\/strip-tenant-id'/);
      expect(src.match(/stripTenantId(Many)?\(/g)?.length ?? 0).toBeGreaterThanOrEqual(minUses);
      expect(src).not.toMatch(/NextResponse\.json\(\{ (data|order|contract): (row|results|order|contract|newFollowUp) \}/);
    });
  }
});
