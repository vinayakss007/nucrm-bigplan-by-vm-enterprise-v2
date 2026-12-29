/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('#5061: deal detail and trash responses omit the tenant key', () => {
  it('deals/[id] GET does not select tenantId into the response row', () => {
    expect(read('app/api/tenant/deals/[id]/route.ts')).not.toMatch(/^\s*tenantId:\s*deals\.tenantId,/m);
  });

  it('trash GET does not project tenant_id for any of the six entity types', () => {
    const src = read('app/api/tenant/trash/route.ts');
    expect(src).not.toMatch(/^\s*tenant_id:\s*\w+\.tenantId/m);
    expect(src).not.toMatch(/^\s*tenant_id:\s*string;/m);
  });
});
