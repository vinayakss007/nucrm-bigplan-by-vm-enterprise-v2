/**
 * Finder report finding 5: no pooled client stays checked out while a pinned
 * scope waits (a workflow's inline-wait sleep, its post-commit sends, an AI
 * provider call).
 *
 * The pool is a fake that counts checked-out clients, and each fake client
 * tracks its transaction status from BEGIN/COMMIT the way pg reports it, so
 * the real request-connection / pinned-slot / drizzle code paths run.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

type Row = Record<string, unknown>;
interface FakeClient {
  id: number;
  queries: string[];
  gucs: Map<string, string>;
  status: 'I' | 'T';
  released: boolean;
  query: (text: unknown, values?: unknown[]) => Promise<{ rows: Row[]; rowCount: number }>;
  release: (err?: unknown) => void;
  getTransactionStatus: () => string;
}

const pool = vi.hoisted(() => ({
  checkedOut: 0,
  maxCheckedOut: 0,
  clients: [] as unknown[],
  makeClient: undefined as unknown as () => unknown,
}));

pool.makeClient = () => {
  const client: FakeClient = {
    id: pool.clients.length + 1,
    queries: [],
    gucs: new Map(),
    status: 'I',
    released: false,
    async query(text: unknown, values?: unknown[]) {
      const sql = typeof text === 'string' ? text : String((text as { text?: string }).text ?? '');
      client.queries.push(sql);
      const head = sql.trim().toLowerCase();
      if (head === 'begin' || head.startsWith('begin')) client.status = 'T';
      if (head === 'commit' || head === 'rollback') client.status = 'I';
      if (sql.includes('unnest($1::text[], $2::text[])')) {
        const [names, vals] = values as [string[], string[]];
        names.forEach((n, i) => client.gucs.set(n, vals[i]!));
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('current_setting(g.name, true)')) {
        const [names] = values as [string[]];
        return { rows: names.map((name) => ({ name, value: client.gucs.get(name) ?? null })), rowCount: names.length };
      }
      if (sql.startsWith("SELECT set_config('app.current_tenant', ''")) {
        client.gucs.clear();
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("set_config('app.current_tenant', $1, false)")) {
        const [tenant, user] = values as [string, string];
        client.gucs.set('app.current_tenant', tenant);
        client.gucs.set('app.current_user', user);
      }
      return { rows: [], rowCount: 0 };
    },
    release() {
      if (client.released) throw new Error(`client ${client.id} released twice`);
      client.released = true;
      pool.checkedOut--;
    },
    getTransactionStatus: () => client.status,
  };
  pool.clients.push(client);
  return client;
};

vi.mock('@/lib/db/pool', () => ({
  getPool: () => ({
    options: { max: 3 },
    async connect() {
      pool.checkedOut++;
      pool.maxCheckedOut = Math.max(pool.maxCheckedOut, pool.checkedOut);
      return pool.makeClient();
    },
  }),
}));

const clients = () => pool.clients as FakeClient[];

beforeEach(() => {
  pool.checkedOut = 0;
  pool.maxCheckedOut = 0;
  pool.clients.length = 0;
});

describe('withConnectionReleased (request-connection + pinned-slot)', () => {
  it('hands the pinned client back before fn and restores the tenant GUCs on the next checkout', async () => {
    const { withConnectionReleased, getPinnedClient } = await import('@/lib/db/request-connection');
    const { withFreshTenantPin } = await import('@/lib/db/rls');

    let during = -1;
    await withFreshTenantPin('t-1', 'u-1', async () => {
      expect(pool.checkedOut).toBe(1);
      await withConnectionReleased(async () => { during = pool.checkedOut; });
      expect(pool.checkedOut).toBe(0);
      await getPinnedClient()!.query('SELECT 1');
      expect(pool.checkedOut).toBe(1);
    });

    expect(during).toBe(0);
    const [first, second] = clients();
    expect(first!.released).toBe(true);
    expect(second!.released).toBe(true);
    // The second client got the first one's tenant before its first query ran.
    const restore = second!.queries.findIndex((q) => q.includes('unnest($1::text[], $2::text[])'));
    expect(restore).toBe(0);
    expect(second!.queries[1]).toBe('SELECT 1');
    expect(pool.checkedOut).toBe(0);
  });

  it('a detached transaction that outlives the scope finishes on its own client, then the client is released idle (2026-12-31 incident)', async () => {
    const { withPinnedConnection, getPinnedClient } = await import('@/lib/db/request-connection');
    let detached: Promise<void> | undefined;
    await withPinnedConnection(async () => {
      const c = getPinnedClient()!;
      // fire-and-forget work: BEGIN now, the rest after the handler returned
      detached = (async () => {
        await c.query('BEGIN');
        await new Promise((r) => setTimeout(r, 50));
        await c.query('INSERT INTO notifications VALUES (1)');
        await c.query('COMMIT');
      })();
      await new Promise((r) => setTimeout(r, 5));
    });
    await detached;
    const [only] = clients();
    expect(clients()).toHaveLength(1); // no fresh connection for the INSERT/COMMIT
    expect(only!.queries.indexOf('INSERT INTO notifications VALUES (1)')).toBeGreaterThan(only!.queries.indexOf('BEGIN'));
    // the reset ran only after COMMIT, and the client went back idle
    const reset = only!.queries.findIndex((q) => q.startsWith("SELECT set_config('app.current_tenant', ''"));
    expect(reset).toBeGreaterThan(only!.queries.indexOf('COMMIT'));
    expect(only!.status).toBe('I');
    expect(only!.released).toBe(true);
    expect(pool.checkedOut).toBe(0);
  });

  it('keeps the client inside an open transaction', async () => {
    const { withConnectionReleased, withPinnedConnection, getPinnedClient } = await import('@/lib/db/request-connection');
    await withPinnedConnection(async () => {
      const c = getPinnedClient()!;
      await c.query('BEGIN');
      await withConnectionReleased(async () => { expect(pool.checkedOut).toBe(1); });
      await c.query('COMMIT');
    });
    expect(clients()).toHaveLength(1);
    expect(pool.checkedOut).toBe(0);
  });

  it('inside fn, a query holds a client only while it runs, and a transaction keeps it until COMMIT', async () => {
    const { withConnectionReleased, withPinnedConnection, getPinnedClient } = await import('@/lib/db/request-connection');
    const seen: number[] = [];
    await withPinnedConnection(async () => {
      const c = getPinnedClient()!;
      await withConnectionReleased(async () => {
        await c.query('SELECT 1');
        seen.push(pool.checkedOut);
        await c.query('BEGIN');
        seen.push(pool.checkedOut);
        await c.query('SELECT 2');
        seen.push(pool.checkedOut);
        await c.query('COMMIT');
        seen.push(pool.checkedOut);
      });
    }, { lazy: true });
    expect(seen).toEqual([0, 1, 1, 0]);
    expect(pool.checkedOut).toBe(0);
    // BEGIN, SELECT 2 and COMMIT ran on one client.
    const txClient = clients().find((cl) => cl.queries.includes('BEGIN'))!;
    expect(txClient.queries.filter((q) => ['BEGIN', 'SELECT 2', 'COMMIT'].includes(q))).toEqual(['BEGIN', 'SELECT 2', 'COMMIT']);
  });

  it('is a plain call outside a pinned scope', async () => {
    const { withConnectionReleased } = await import('@/lib/db/request-connection');
    expect(await withConnectionReleased(async () => 7)).toBe(7);
    expect(clients()).toHaveLength(0);
  });

  it('a query through the pinned client after the scope ended does not leak a checkout', async () => {
    const { withPinnedConnection, getPinnedClient } = await import('@/lib/db/request-connection');
    let escaped: { query: (s: string) => Promise<unknown> } | undefined;
    await withPinnedConnection(async () => { escaped = getPinnedClient(); }, { lazy: true });
    await escaped!.query('SELECT late');
    expect(pool.checkedOut).toBe(0);
    expect(clients()[0]!.released).toBe(true);
  });

  it('carries over exactly the GUCs the reset clears', async () => {
    const { gucNamesOf } = await import('@/lib/db/pinned-slot');
    const src = readFileSync('lib/db/request-connection.ts', 'utf8');
    const reset = src.match(/const RESET_TENANT_GUCS_SQL =\s*"([^"]+)"/)![1]!;
    const names = gucNamesOf(reset);
    expect(names).toHaveLength(21);
    expect(names).toContain('app.current_tenant');
    expect(names).toContain('app.is_super_admin');
  });
});

vi.mock('@/lib/automation/workflow-action-node', () => ({
  deliverDeferredActions: vi.fn(async () => {
    sendDuring.push(pool.checkedOut);
    return 0;
  }),
}));
vi.mock('@/lib/automation/workflow-outbox', () => ({
  finaliseIfDrained: vi.fn(async () => true),
  markFinishPending: vi.fn(async () => undefined),
  outboxFailures: vi.fn(async () => []),
  runFailureMessage: (f: string[]) => f.join('; '),
}));
vi.mock('@/lib/automation/workflow-execution-status', () => ({
  updateExecution: vi.fn(async () => undefined),
}));
const sendDuring: number[] = [];

describe('runAfterCommit: the inline-wait sleep runs with no client checked out', () => {
  it('sleeps and delivers with the pin released, and runs the next segment on a restored client', async () => {
    const { runAfterCommit } = await import('@/lib/automation/workflow-segment');
    const { withFreshTenantPin } = await import('@/lib/db/rls');
    sendDuring.length = 0;

    const realSetTimeout = globalThis.setTimeout;
    const sleptWith: number[] = [];
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 25) sleptWith.push(pool.checkedOut);
      return realSetTimeout(fn, ms);
    }) as typeof setTimeout);

    const walkGraph = vi.fn(async () => 0);
    const walk = {
      nodes: [], children: new Map(), executionId: 'e-1', tenantId: 't-1', userId: 'u-1', ctx: {},
      visited: new Set<string>(), actionFailures: [], dryRun: false, stack: [], outbox: [], delayMs: 25,
    };

    try {
      await withFreshTenantPin('t-1', 'u-1', async () => {
        expect(pool.checkedOut).toBe(1);
        const end = await runAfterCommit(walk, 'inline-wait', false, walkGraph);
        expect(end).toBe('finished');
      });
    } finally {
      spy.mockRestore();
    }

    expect(sleptWith).toEqual([0]);
    expect(sendDuring.every((n) => n === 0)).toBe(true);
    expect(walkGraph).toHaveBeenCalledTimes(1);
    // The next segment's transaction ran on a second checkout carrying the tenant.
    const next = clients()[1]!;
    expect(next.queries[0]).toContain('unnest($1::text[], $2::text[])');
    expect(next.gucs.size).toBe(0); // reset at scope end
    expect(next.queries.map((q) => q.toLowerCase())).toContain('begin');
    expect(pool.checkedOut).toBe(0);
    expect(pool.maxCheckedOut).toBe(1);
  });
});

describe('the workflow and AI paths go through withConnectionReleased', () => {
  const read = (p: string) => readFileSync(p, 'utf8');
  it('workflow-segment releases around the delivery and the sleep', () => {
    const src = read('lib/automation/workflow-segment.ts');
    expect(src).toContain('await withConnectionReleased(() => deliverDeferredActions(');
    expect(src).toContain('await withConnectionReleased(() => new Promise(r => setTimeout(r, walk.delayMs)));');
  });
  it('the outbox send and the AI provider call release too', () => {
    expect(read('lib/automation/workflow-action-node.ts')).toContain('await withConnectionReleased(() => sendDeferred(');
    expect(read('lib/ai/gateway.ts')).toContain('await withConnectionReleased(() => callProvider(');
  });
});
