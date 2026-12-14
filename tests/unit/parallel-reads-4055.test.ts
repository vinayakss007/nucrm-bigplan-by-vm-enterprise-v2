/**
 * Unit tests for runParallelReads (#4055) — the parallel-read escape hatch
 * for the per-request pinned connection.
 *
 * The pin serializes every query on one client, so a Promise.all fan-out
 * runs one round trip at a time. runParallelReads must prove:
 *   - outside a pinned scope it is a plain Promise.all (no extra checkouts —
 *     the pool-bound db already parallelizes);
 *   - inside a pinned scope each worker runs on its OWN client (never the
 *     parent pinned one), capped at the requested concurrency, with the
 *     tenant identity snapshot applied via set_config before any task runs;
 *   - a throwing task propagates its error and every worker client is still
 *     released (and untracked from the leak detector);
 *   - heterogeneous tuples keep their per-element types (the contact page
 *     destructures 10 differently-typed reads).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type MockClient = {
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
};

let clients: MockClient[];

function makeClient(): MockClient {
  return {
    query: vi.fn(async (sql: string) => {
      if (String(sql).includes("current_setting('app.current_tenant', true)")) {
        return { rows: [{ current_tenant: 'tenant-1', current_user: 'user-1', is_super_admin: 'false' }] };
      }
      return { rows: [] };
    }),
    release: vi.fn(),
  };
}

const mockPool = {
  connect: vi.fn(async () => {
    const c = makeClient();
    clients.push(c);
    return c;
  }),
};

vi.mock('@/lib/db/pool', () => ({
  getPool: vi.fn(() => mockPool),
}));

describe('db/runParallelReads (#4055 parallel-read escape hatch)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clients = [];
  });

  it('falls back to plain Promise.all outside a pinned scope (no checkouts)', async () => {
    const { runParallelReads, getPinnedClient } = await import('@/lib/db/request-connection');

    const seenInside: unknown[] = [];
    const res = await runParallelReads([
      async () => { seenInside.push(getPinnedClient()); return 'a'; },
      async () => { seenInside.push(getPinnedClient()); return 'b'; },
    ]);

    expect(res).toEqual(['a', 'b']);
    expect(seenInside).toEqual([undefined, undefined]);
    expect(mockPool.connect).not.toHaveBeenCalled();
  });

  it('runs tasks on separate worker clients with the tenant GUCs applied, capped at concurrency', async () => {
    const { withPinnedConnection, getPinnedClient, runParallelReads } = await import('@/lib/db/request-connection');
    const { runWithTenantCarrier, setTenantCarrier } = await import('@/lib/db/tenant-carrier');
    const { getTrackedCount, resetLeakDetector } = await import('@/lib/db/leak-detector');
    resetLeakDetector();

    let active = 0;
    let maxActive = 0;
    const task = (n: number) => async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      seen.push(getPinnedClient());
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return n;
    };
    const seen: unknown[] = [];

    await withPinnedConnection(async () => {
      const parentPinned = getPinnedClient();
      await runWithTenantCarrier(async () => {
        setTenantCarrier('tenant-9', 'user-9');
        const res = await runParallelReads([task(1), task(2), task(3), task(4)], { concurrency: 2 });

        expect(res).toEqual([1, 2, 3, 4]);
        // Parallel (>1) but capped at the concurrency bound (==2), and every
        // task ran under a worker client, never the parent pinned client.
        expect(maxActive).toBe(2);
        expect(seen.every((c) => c !== undefined && c !== parentPinned)).toBe(true);
        expect(new Set(seen).size).toBe(2);
      });
      // Parent pinned client still held by the outer scope.
      expect(getTrackedCount()).toBe(1);
    });

    // clients[0] is the parent pin; clients[1..2] are the two workers. Each
    // worker got the carrier identity applied before its tasks ran, and was
    // reset + released exactly once.
    const workers = clients.slice(1);
    expect(workers).toHaveLength(2);
    for (const w of workers) {
      const [sql, params] = w.query.mock.calls[0] as [string, unknown[]];
      expect(String(sql)).toContain("set_config('app.current_tenant', $1, false)");
      expect(params).toEqual(['tenant-9', 'user-9', 'false']);
      expect(w.release).toHaveBeenCalledTimes(1);
    }
    expect(getTrackedCount()).toBe(0);
  });

  it('propagates a task error and still releases every worker client', async () => {
    const { withPinnedConnection, runParallelReads } = await import('@/lib/db/request-connection');
    const { getTrackedCount, resetLeakDetector } = await import('@/lib/db/leak-detector');
    resetLeakDetector();

    await withPinnedConnection(async () => {
      await expect(
        runParallelReads([
          async () => 1,
          async () => { throw new Error('boom'); },
          async () => 3,
        ], { concurrency: 2 }),
      ).rejects.toThrow('boom');
      // Let sibling workers observe the failure flag and unwind.
      await new Promise((r) => setTimeout(r, 20));
      expect(clients.slice(1).every((c) => c.release.mock.calls.length === 1)).toBe(true);
      expect(getTrackedCount()).toBe(1); // only the outer parent pin remains
    });
    expect(getTrackedCount()).toBe(0);
  });

  it('returns [] for no tasks without checking out a worker client', async () => {
    const { withPinnedConnection, runParallelReads } = await import('@/lib/db/request-connection');

    await withPinnedConnection(async () => {
      const before = mockPool.connect.mock.calls.length;
      await expect(runParallelReads([])).resolves.toEqual([]);
      expect(mockPool.connect.mock.calls.length).toBe(before);
    });
  });

  it('preserves heterogeneous tuple element types', async () => {
    const { runParallelReads } = await import('@/lib/db/request-connection');

    const [s, n, b] = await runParallelReads([
      async (): Promise<string> => 's',
      async (): Promise<number> => 42,
      async (): Promise<boolean> => true,
    ]);

    const sLen: number = s.length;
    const nPlus: number = n + 1;
    const bVal: boolean = b;
    expect([sLen, nPlus, bVal]).toEqual([1, 43, true]);
  });
});
