/**
 * Live multi-user sim (2026-12-31): 13 workspaces, 39 users, 22 req/s. 1,475 of
 * 4,345 calls answered 500 at a 27 ms median, every one `25P02 current
 * transaction is aborted` on BEGIN. A request scope that ended with its
 * transaction still open or aborted released that client to the pool as-is
 * (the tenant reset failed silently), so each later request drawing it failed.
 * The slot now rolls such a client back, and destroys it if it still isn't idle
 * or its tenant reset fails.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Status = 'I' | 'T' | 'E';
const h = vi.hoisted(() => ({ clients: [] as FakeClient[] }));
interface FakeClient {
  status: Status;
  queries: string[];
  released: unknown[];
  failRollback?: boolean;
  failReset?: boolean;
  query: (sql: string) => Promise<{ rows: unknown[] }>;
  release: (err?: unknown) => void;
  getTransactionStatus: () => Status;
}

function fakeClient(status: Status, opts: Partial<FakeClient> = {}): FakeClient {
  const c: FakeClient = {
    status, queries: [], released: [], ...opts,
    async query(sql: string) {
      c.queries.push(sql);
      if (sql === 'ROLLBACK') {
        if (c.failRollback) throw new Error('connection lost');
        c.status = 'I';
        return { rows: [] };
      }
      if (c.status === 'E') throw Object.assign(new Error('current transaction is aborted'), { code: '25P02' });
      if (sql.startsWith('SELECT set_config') && c.failReset) throw new Error('reset failed');
      return { rows: [] };
    },
    release(err?: unknown) { c.released.push(err); },
    getTransactionStatus() { return c.status; },
  };
  return c;
}

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ connect: async () => h.clients.shift() }) }));
vi.mock('@/lib/db/leak-detector', () => ({ trackClient: () => 1, releaseClient: () => undefined }));

import { PinnedSlot } from '@/lib/db/pinned-slot';

const RESET = "SELECT set_config('app.current_tenant', '', false)";
const slot = () => new PinnedSlot({ serialize: (c) => c, drain: async () => undefined, resetSql: RESET });

beforeEach(() => { h.clients = []; });

describe('PinnedSlot release never hands a non-idle client to the next request', () => {
  it('returns an idle client to the pool after the tenant reset', async () => {
    const c = fakeClient('I'); h.clients.push(c);
    const s = slot(); await s.acquire(); await s.close();
    expect(c.queries).toEqual([RESET]);
    expect(c.released).toEqual([undefined]);
  });

  it('rolls back an aborted transaction, then resets and returns the client', async () => {
    const c = fakeClient('E'); h.clients.push(c);
    const s = slot(); await s.acquire(); await s.close();
    expect(c.queries).toEqual(['ROLLBACK', RESET]);
    expect(c.released).toEqual([undefined]);
  });

  it('rolls back a transaction left open by detached work', async () => {
    const c = fakeClient('T'); h.clients.push(c);
    const s = slot(); await s.acquire(); await s.close();
    expect(c.queries[0]).toBe('ROLLBACK');
    expect(c.released).toEqual([undefined]);
  });

  it('destroys the client when the rollback fails', async () => {
    const c = fakeClient('E', { failRollback: true }); h.clients.push(c);
    const s = slot(); await s.acquire(); await s.close();
    expect(c.released).toEqual([true]);
  });

  it('destroys the client when the tenant reset fails, so no stale tenant context is reused', async () => {
    const c = fakeClient('I', { failReset: true }); h.clients.push(c);
    const s = slot(); await s.acquire(); await s.close();
    expect(c.released).toEqual([true]);
  });
});
