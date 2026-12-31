/**
 * 2026-12-31 incident: a client released inside a failed transaction went back
 * to the pool, and every later checkout failed with 25P02 ("current transaction
 * is aborted") until the container restarted. releaseClean() rolls such a client
 * back, or destroys it, and the pinned slot uses it at scope close.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { releaseClean, inTransaction } from '@/lib/db/release-clean';

function fakeClient(opts: { status: 'I' | 'T' | 'E'; rollbackFails?: boolean; resetFails?: boolean; staysDirty?: boolean }) {
  let status = opts.status;
  const queries: string[] = [];
  const release = vi.fn();
  const client = {
    getTransactionStatus: () => status,
    query: vi.fn(async (sql: string) => {
      queries.push(sql);
      if (sql === 'ROLLBACK') {
        if (opts.rollbackFails) throw new Error('connection lost');
        if (!opts.staysDirty) status = 'I';
        return { rows: [] };
      }
      if (opts.resetFails) throw Object.assign(new Error('current transaction is aborted'), { code: '25P02' });
      return { rows: [] };
    }),
    release,
  };
  return { client: client as unknown as PoolClient, queries, release };
}

const RESET = "SELECT set_config('app.current_tenant', '', false)";

describe('releaseClean never returns a dirty client to the pool', () => {
  it('an idle client is reset and released for reuse', async () => {
    const c = fakeClient({ status: 'I' });
    await releaseClean(c.client, RESET);
    expect(c.queries).toEqual([RESET]);
    expect(c.release).toHaveBeenCalledWith();
  });

  it.each(['T', 'E'] as const)('a client in state %s is rolled back, reset and reused', async (status) => {
    const c = fakeClient({ status });
    expect(inTransaction(c.client)).toBe(true);
    await releaseClean(c.client, RESET);
    expect(c.queries).toEqual(['ROLLBACK', RESET]);
    expect(c.release).toHaveBeenCalledWith();
  });

  it('a failed ROLLBACK destroys the client', async () => {
    const c = fakeClient({ status: 'E', rollbackFails: true });
    await releaseClean(c.client, RESET);
    expect(c.release).toHaveBeenCalledTimes(1);
    expect(c.release.mock.calls[0]![0]).toBeInstanceOf(Error);
  });

  it('a client still in a transaction after ROLLBACK is destroyed', async () => {
    const c = fakeClient({ status: 'E', staysDirty: true });
    await releaseClean(c.client, RESET);
    expect(c.release.mock.calls[0]![0]).toBeInstanceOf(Error);
  });

  it('a failed reset destroys the client instead of reusing it (the incident)', async () => {
    const c = fakeClient({ status: 'I', resetFails: true });
    await releaseClean(c.client, RESET);
    expect(c.release.mock.calls[0]![0]).toBeInstanceOf(Error);
  });

  it('every release site goes through it, and the pool handler rolls back first', () => {
    const root = process.cwd();
    const slot = readFileSync(join(root, 'lib/db/pinned-slot.ts'), 'utf8');
    const rc = readFileSync(join(root, 'lib/db/request-connection.ts'), 'utf8');
    const pool = readFileSync(join(root, 'lib/db/pool.ts'), 'utf8');
    // doRelease has #5595's own rollback-or-destroy; the after-close checkout uses releaseClean.
    expect(slot).toContain("raw.release(healthy ? undefined : true)");
    expect(slot.match(/releaseClean\(raw, this\.deps\.resetSql\)/g)).toHaveLength(1);
    expect(rc).toContain('releaseClean(raw, RESET_TENANT_GUCS_SQL)');
    expect(pool).toMatch(/if \(inTransaction\(client\)\) void client\.query\('ROLLBACK'\)/);
  });
});
