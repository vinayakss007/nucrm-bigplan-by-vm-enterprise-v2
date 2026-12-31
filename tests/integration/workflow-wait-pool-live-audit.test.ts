/**
 * Finder report finding 5, against a real Postgres: N workflow runs with an
 * inline wait, dispatched the way lib/automation/dispatch.ts does it (one
 * withFreshTenantPin around each run), on a pool of k < N clients.
 *
 * Before the fix each run held its pinned client through the sleep, so with
 * N > k the runs past the first k waited on checkout until
 * connectionTimeoutMillis and failed. The control case below reproduces that
 * with the same pool. With the fix the sleep holds no client: every run
 * completes, runs overlap, the wait shows zero clients checked out, and the
 * segment after the wait still sees its tenant (DATABASE_URL can be a
 * non-superuser role, so RLS would refuse the writes if the GUCs were lost).
 *
 * Creates its own tenant, user and workflows (unique names) and deletes them.
 * FIXTURE_DATABASE_URL is the owner connection for setup and assertions.
 * Self-skips when no database is reachable.
 *
 * Proprietary & confidential. NuCRM Enterprise — Property of abetworks.in.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const POOL_MAX = 3;
const RUNS = 6;
const WAIT_SECONDS = 3;
process.env['DATABASE_POOL_MAX'] = String(POOL_MAX);
process.env['DATABASE_CONNECTION_TIMEOUT_MS'] = '1500';

const sends: Array<{ to: string; at: number }> = [];
vi.mock('@/lib/email/service', () => ({
  sendEmail: async ({ to }: { to: string }) => {
    sends.push({ to, at: Date.now() });
    return { success: true, messageId: `m-${sends.length}` };
  },
}));

async function isDatabaseAvailable(): Promise<boolean> {
  const url = process.env.DATABASE_URL;
  if (!url) return false;
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 3000 });
  try {
    const { rows } = await pool.query(`SELECT to_regclass('public.workflow_action_outbox') AS t`);
    await pool.end();
    return rows[0]?.t != null;
  } catch {
    await pool.end().catch(() => {});
    return false;
  }
}

const dbAvailable = await isDatabaseAvailable();
const d = dbAvailable ? describe : describe.skip;

d(`workflow inline waits on a pool of ${POOL_MAX} (finding 5)`, () => {
  let fixture: Pool;
  const tag = `secdb-wait-${randomUUID().slice(0, 8)}`;
  let tenantId = '';
  let userId = '';

  beforeAll(async () => {
    fixture = new Pool({ connectionString: process.env.FIXTURE_DATABASE_URL ?? process.env.DATABASE_URL, max: 2 });
    const u = await fixture.query(`INSERT INTO users (email) VALUES ($1) RETURNING id`, [`${tag}@example.test`]);
    userId = u.rows[0].id;
    const t = await fixture.query(`INSERT INTO tenants (name, slug, owner_id) VALUES ($1, $1, $2) RETURNING id`, [tag, userId]);
    tenantId = t.rows[0].id;
    await fixture.query(`INSERT INTO tenant_members (tenant_id, user_id, status) VALUES ($1, $2, 'active')`, [tenantId, userId]);
  });

  afterAll(async () => {
    if (tenantId) await fixture.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    if (userId) await fixture.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await fixture.end().catch(() => {});
    const { getPool } = await import('@/lib/db/pool');
    await getPool().end().catch(() => {});
  });

  /** Sample how many app-pool clients are checked out, every 50 ms. */
  async function sampled<T>(work: () => Promise<T>): Promise<{ result: T; samples: Array<{ at: number; out: number }> }> {
    const { getPool } = await import('@/lib/db/pool');
    const p = getPool() as unknown as { totalCount: number; idleCount: number };
    const samples: Array<{ at: number; out: number }> = [];
    const timer = setInterval(() => samples.push({ at: Date.now(), out: p.totalCount - p.idleCount }), 50);
    try {
      return { result: await work(), samples };
    } finally {
      clearInterval(timer);
    }
  }

  it(`control: ${RUNS} pins held through a ${WAIT_SECONDS}s sleep exhaust the pool and time out`, async () => {
    const { withPinnedConnection } = await import('@/lib/db/request-connection');
    const { db } = await import('@/drizzle/db');
    const { sql } = await import('drizzle-orm');
    const outcomes = await Promise.allSettled(Array.from({ length: RUNS }, () => withPinnedConnection(async () => {
      await db.execute(sql`SELECT 1`);
      await new Promise((r) => setTimeout(r, WAIT_SECONDS * 1000));
    })));
    const failed = outcomes.filter((o) => o.status === 'rejected') as PromiseRejectedResult[];
    console.log(`[finding5] control: ${RUNS - failed.length} ok, ${failed.length} failed: ${failed[0] ? String(failed[0].reason?.message) : '-'}`);
    expect(failed.length).toBe(RUNS - POOL_MAX);
    expect(String(failed[0]!.reason?.message)).toMatch(/timeout/i);
  }, 20_000);

  it(`${RUNS} dispatched runs with a ${WAIT_SECONDS}s inline wait all complete, and the wait holds no client`, async () => {
    const { executeWorkflow } = await import('@/lib/automation/workflow-executor');
    const { withFreshTenantPin } = await import('@/lib/db/rls');
    sends.length = 0;

    const ids: string[] = [];
    for (let i = 0; i < RUNS; i++) {
      const nodes = [
        { id: 't', type: 'trigger', data: {} },
        { id: 'w', type: 'wait', data: { duration: WAIT_SECONDS, unit: 'seconds' } },
        { id: 'a', type: 'action_send_email', data: { to: `${tag}-${i}@example.test`, subject: 'hi', body: 'b' } },
      ];
      const edges = [{ id: 'e1', source: 't', target: 'w' }, { id: 'e2', source: 'w', target: 'a' }];
      const w = await fixture.query(
        `INSERT INTO workflows (tenant_id, name, status, nodes, edges) VALUES ($1, $2, 'active', $3, $4) RETURNING id`,
        [tenantId, `${tag}-${i}`, JSON.stringify(nodes), JSON.stringify(edges)],
      );
      ids.push(w.rows[0].id);
    }

    const started = Date.now();
    const { result: outcomes, samples } = await sampled(() => Promise.allSettled(ids.map((workflowId) =>
      withFreshTenantPin(tenantId, userId, () => executeWorkflow({ tenantId, userId, workflowId })))));
    const elapsed = Date.now() - started;

    const failed = outcomes.filter((o) => o.status === 'rejected');
    expect(failed).toEqual([]);
    const executionIds = outcomes.map((o) => (o as PromiseFulfilledResult<string>).value);
    const rows = await fixture.query(
      `SELECT status, error_message FROM workflow_executions WHERE id = ANY($1::uuid[])`, [executionIds],
    );
    expect(rows.rows.map((r) => r.status)).toEqual(Array(RUNS).fill('completed'));
    expect(sends).toHaveLength(RUNS);
    const waitLogs = await fixture.query(
      `SELECT count(DISTINCT workflow_execution_id)::int AS n FROM workflow_execution_logs WHERE workflow_execution_id = ANY($1::uuid[]) AND step_name = 'wait'`,
      [executionIds],
    );
    expect(waitLogs.rows[0].n).toBe(RUNS);

    // Mid-wait, nothing is checked out; overall never more than the pool.
    const mid = samples.filter((s) => s.at > started + 1000 && s.at < started + WAIT_SECONDS * 1000 - 300);
    const maxOut = Math.max(...samples.map((s) => s.out));
    console.log(`[finding5] fixed: ${RUNS} runs on pool ${POOL_MAX} in ${elapsed} ms; max checked out ${maxOut}; ` +
      `mid-wait samples ${mid.length}, max checked out mid-wait ${Math.max(0, ...mid.map((s) => s.out))}`);
    expect(mid.length).toBeGreaterThan(10);
    expect(mid.every((s) => s.out === 0)).toBe(true);
    expect(maxOut).toBeLessThanOrEqual(POOL_MAX);
    // The runs overlapped instead of queuing for a client: one wait, not two.
    expect(elapsed).toBeLessThan(WAIT_SECONDS * 1000 * 2);
  }, 30_000);
});
