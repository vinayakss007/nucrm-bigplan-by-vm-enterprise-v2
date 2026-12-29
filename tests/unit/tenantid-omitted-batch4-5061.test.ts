/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('#5061: hand-built projections in contacts, meetings and deals omit the tenant key', () => {
  for (const file of [
    'app/api/tenant/contacts/route.ts',
    'app/api/tenant/meetings/route.ts',
    'app/api/tenant/deals/route.ts',
  ]) {
    it(`${file} does not project tenant_id or select tenantId for the response`, () => {
      const src = read(file);
      expect(src).not.toMatch(/\btenant_id:\s*\w+\.(tenantId|tenant_id)\b/);
      expect(src).not.toMatch(/^\s*tenantId:\s*(contacts|meetings)\.tenantId,/m);
    });
  }
});
