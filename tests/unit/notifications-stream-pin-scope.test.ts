import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');

/**
 * #4593/#4594 follow-up: the SSE stream outlives its request. Its interval
 * callbacks inherit the request's AsyncLocalStorage pinned-connection store,
 * but the pinned client is released when the handler returns. A tick that
 * queried through that inherited store used a connection the request no
 * longer owned (pool exhaustion / "timeout exceeded when trying to connect"
 * on unrelated widgets). The route must exit the pin and open a fresh
 * tenant transaction per tick.
 */
describe('notifications SSE does not query through a released pin', () => {
  it('request-connection exports withoutPinnedConnection built on ALS exit', () => {
    const src = read('lib/db/request-connection.ts');
    expect(src).toContain('export function withoutPinnedConnection');
    expect(src).toContain('pinnedConnectionStorage.exit(fn)');
  });

  it('every stream tick reads through withoutPinnedConnection + withTenantDb', () => {
    const src = read('app/api/tenant/notifications/stream/route.ts');
    expect(src).toContain('withoutPinnedConnection(');
    expect(src).toContain('withTenantDb(tid, uid');
    // the raw singleton must not be used for the periodic read
    expect(src).not.toMatch(/await db\.select\(/);
  });
});
