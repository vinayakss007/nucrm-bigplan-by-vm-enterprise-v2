import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');

/**
 * #4686: the JSON export streams its body after withApiRoute released the
 * request's pinned connection. pull() must not execute the query through the
 * inherited pin; it exits it and reads each chunk in a fresh tenant
 * transaction.
 */
describe('tenant export stream does not query through a released pin', () => {
  it('chunks read through withoutPinnedConnection + withTenantDb, not a bound query', () => {
    const src = read('app/api/tenant/export/route.ts');
    expect(src).toContain('withoutPinnedConnection(');
    expect(src).toContain('withTenantDb(ctx.tenantId, ctx.userId');
    // the pre-#4686 shape: a query object bound to the singleton, executed in pull
    expect(src).not.toMatch(/await query![\s\S]{0,80}orderBy/);
    expect(src).toContain('buildQuery!(tx)');
  });
});
