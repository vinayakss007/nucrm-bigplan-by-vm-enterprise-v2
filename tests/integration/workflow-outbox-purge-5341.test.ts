/**
 * #5341 — the workflow outbox retention purge, against a real Postgres.
 *
 * Proves, on rows this file inserts with chosen ages and states:
 *   - 'sent' and 'failed' rows older than the cutoff are deleted;
 *   - recent finished rows, and 'pending' / 'sending' rows of any age, stay;
 *   - another tenant's old rows are untouched by this tenant's purge;
 *   - more than one batch is deleted in a run (OUTBOX_PURGE_BATCH = 1000);
 *   - two purges running at once both succeed and delete each row once;
 *   - the cron sweep purges only when it gets the hourly slot.
 *
 * `lib/cache` is mocked (the hourly slot is a Redis key), and the cron test's
 * tenant walk is limited to this file's tenant, so a shared database's other
 * tenants are neither swept nor purged. Creates its own
 * tenants, user and workflow (unique names) and deletes them afterwards;
 * FIXTURE_DATABASE_URL, when set, is the owner connection for that setup.
 * Self-skips when no database with the 0165 table is reachable.
 *
 * Proprietary & confidential. NuCRM Enterprise — Property of abetworks.in.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const slot = vi.hoisted(() => ({ acquired: true, calls: [] as Array<[string, number]> }));
vi.mock('@/lib/cache', async (orig) => ({
  ...(await orig<typeof import('@/lib/cache')>()),
  acquireLock: async (key: string, ttl: number) => {
    slot.calls.push([key, ttl]);
    return slot.acquired ? { acquired: true, value: 'v' } : { acquired: false, value: '', reason: 'held' };
  },
}));

// The real sweepTenants walks every tenant; visit only the ones named here.
const scope = vi.hoisted(() => ({ tenants: [] as Array<[string, string]> }));
vi.mock('@/lib/cron/tenant-scope', async (orig) => ({
  ...(await orig<typeof import('@/lib/cron/tenant-scope')>()),
  sweepTenants: async (_context: string, body: (tenantId: string, userId: string) => Promise<void>) => {
    const failed: Array<{ tenantId: string; error: string }> = [];
    for (const [tenantId, userId] of scope.tenants) {
      try { await body(tenantId, userId); } catch (err) { failed.push({ tenantId, error: String(err) }); }
    }
    return { visited: scope.tenants.length, skipped: [], failed };
  },
}));

async function isDatabaseAvailable(): Promise<boolean> {
  const url = process.env.DATABASE_URL;
  if (!url) return false;
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 3000 });
  try {
    const { rows } = await pool.query(`SELECT to_regclass('public.workflow_action_outbox') AS t`);
    return rows[0]?.t != null;
  } catch {
    return false;
  } finally {
    await pool.end().catch(() => {});
  }
}

const dbAvailable = await isDatabaseAvailable();
const d = dbAvailable ? describe : describe.skip;
const DAY = 86_400_000;

d('workflow outbox retention purge, against Postgres (#5341)', () => {
  let pool: Pool;
  const tag = `sf-purge-${randomUUID().slice(0, 8)}`;
  let userId = '';
  const tenants: string[] = [];
  const executions = new Map<string, string>();

  async function makeTenant(suffix: string): Promise<string> {
    const slug = `${tag}-${suffix}`;
    const t = await pool.query(`INSERT INTO tenants (name, slug, owner_id) VALUES ($1, $1, $2) RETURNING id`, [slug, userId]);
    const tenantId = t.rows[0].id as string;
    tenants.push(tenantId);
    await pool.query(`INSERT INTO tenant_members (tenant_id, user_id, status) VALUES ($1, $2, 'active')`, [tenantId, userId]);
    const w = await pool.query(
      `INSERT INTO workflows (tenant_id, name, status, nodes, edges) VALUES ($1, $2, 'active', '[]', '[]') RETURNING id`,
      [tenantId, slug],
    );
    const e = await pool.query(
      `INSERT INTO workflow_executions (workflow_id, tenant_id, status) VALUES ($1, $2, 'completed') RETURNING id`,
      [w.rows[0].id, tenantId],
    );
    executions.set(tenantId, e.rows[0].id);
    return tenantId;
  }

  /** Insert `count` outbox rows in `status`, created `ageDays` ago; `label` goes in data. */
  async function rows(tenantId: string, status: string, ageDays: number, label: string, count = 1) {
    await pool.query(
      `INSERT INTO workflow_action_outbox (tenant_id, execution_id, action_type, payload, data, status, created_at)
       SELECT $1, $2, 'send_email', '{}'::jsonb, jsonb_build_object('label', $3::text), $4, now() - make_interval(days => $5)
       FROM generate_series(1, $6)`,
      [tenantId, executions.get(tenantId), label, status, ageDays, count],
    );
  }

  async function labels(tenantId: string): Promise<Record<string, number>> {
    const r = await pool.query(
      `SELECT data->>'label' AS label, count(*)::int AS n FROM workflow_action_outbox WHERE tenant_id = $1 GROUP BY 1`,
      [tenantId],
    );
    return Object.fromEntries(r.rows.map((x) => [x.label, x.n]));
  }

  const mod = () => import('@/lib/automation/workflow-outbox-sweep');

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.FIXTURE_DATABASE_URL ?? process.env.DATABASE_URL, max: 2 });
    const u = await pool.query(`INSERT INTO users (email) VALUES ($1) RETURNING id`, [`${tag}@example.test`]);
    userId = u.rows[0].id;
  });

  afterAll(async () => {
    for (const id of tenants) await pool.query(`DELETE FROM tenants WHERE id = $1`, [id]);
    if (userId) await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await pool.end().catch(() => {});
  });

  it('deletes old sent/failed rows only, keeps recent and unfinished ones and other tenants\' rows', async () => {
    const a = await makeTenant('a');
    const b = await makeTenant('b');
    await rows(a, 'sent', 40, 'old-sent', 3);
    await rows(a, 'failed', 31, 'old-failed', 2);
    await rows(a, 'sent', 5, 'recent-sent');
    await rows(a, 'failed', 29, 'recent-failed');
    await rows(a, 'pending', 60, 'old-pending');
    await rows(a, 'sending', 60, 'old-sending');
    await rows(b, 'sent', 40, 'other-tenant-old');

    const { purgeTenantOutbox } = await mod();
    const purged = await purgeTenantOutbox(a, userId, new Date(Date.now() - 30 * DAY));
    expect(purged).toBe(5);
    expect(await labels(a)).toEqual({ 'recent-sent': 1, 'recent-failed': 1, 'old-pending': 1, 'old-sending': 1 });
    expect(await labels(b)).toEqual({ 'other-tenant-old': 1 });
  });

  it('works through more than one batch, and two concurrent purges split the rows without error', async () => {
    const c = await makeTenant('c');
    await rows(c, 'sent', 45, 'old', 2500);
    await rows(c, 'pending', 45, 'old-pending', 3);

    const { purgeTenantOutbox, OUTBOX_PURGE_BATCH } = await mod();
    expect(OUTBOX_PURGE_BATCH).toBe(1000);
    const before = new Date(Date.now() - 30 * DAY);
    const [x, y] = await Promise.all([purgeTenantOutbox(c, userId, before), purgeTenantOutbox(c, userId, before)]);
    expect(x + y).toBe(2500);
    expect(await labels(c)).toEqual({ 'old-pending': 3 });
  });

  it('the cron sweep purges once it holds the hourly slot, with WORKFLOW_OUTBOX_RETENTION_DAYS', async () => {
    const e = await makeTenant('e');
    await rows(e, 'sent', 12, 'twelve-days');
    await rows(e, 'sent', 8, 'eight-days');
    scope.tenants = [[e, userId]];
    const { deliverStaleWorkflowOutbox, OUTBOX_PURGE_LOCK_KEY } = await mod();
    vi.stubEnv('WORKFLOW_OUTBOX_RETENTION_DAYS', '10');
    try {
      slot.acquired = false;
      const skipped = await deliverStaleWorkflowOutbox();
      expect(skipped.purgeRan).toBe(false);
      expect(skipped.purged).toBe(0);
      expect(await labels(e)).toEqual({ 'twelve-days': 1, 'eight-days': 1 });

      slot.acquired = true;
      slot.calls.length = 0;
      const ran = await deliverStaleWorkflowOutbox();
      expect(slot.calls).toEqual([[OUTBOX_PURGE_LOCK_KEY, 3600]]);
      expect(ran.purgeRan).toBe(true);
      expect(ran.tenantsFailed).toBe(0);
      expect(ran.purged).toBeGreaterThanOrEqual(1);
      expect(await labels(e)).toEqual({ 'eight-days': 1 });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
