/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? routes(p) : name === 'route.ts' ? [p] : [];
  });
}

describe('#5061: the public /api/v1 API never returns the tenant key', () => {
  for (const file of routes(join(process.cwd(), 'app/api/v1'))) {
    const rel = file.slice(process.cwd().length + 1);
    it(`${rel} projects no tenant_id`, () => {
      const src = readFileSync(file, 'utf8');
      expect(src).not.toMatch(/\btenant_id:\s*\w+\.(tenantId|tenant_id)\b/);
    });
  }

  it('create/update responses that spread the DB row strip the camelCase key first', () => {
    for (const f of ['contacts/route.ts', 'contacts/[id]/route.ts', 'deals/route.ts']) {
      const src = readFileSync(join(process.cwd(), 'app/api/v1', f), 'utf8');
      expect(src, f).toMatch(/\.\.\.stripTenantId\(result\)/);
      expect(src, f).not.toMatch(/\.\.\.result,/);
    }
  });
});
