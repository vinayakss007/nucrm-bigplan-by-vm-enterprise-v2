/**
 * #5304 — the workflow send outbox (0165), against a real Postgres.
 *
 * Drives the real executor, outbox and sweep. Only the email provider is
 * mocked (it counts sends), plus a switch that drops the in-process
 * post-commit delivery to stand in for a process that died right after the
 * commit. Proves:
 *   - the normal path sends once, after commit, and the sweep adds nothing;
 *   - the crash case: the committed row survives, the sweep leaves it alone
 *     until it is OUTBOX_SWEEP_AFTER_MS old, then sends it exactly once and
 *     writes the run's final status;
 *   - two sweeps running at once send each row exactly once;
 *   - a send that fails in the sweep fails the run.
 *
 * Creates its own tenant, user and workflow (unique names) and deletes them
 * afterwards. FIXTURE_DATABASE_URL, when set, is the owner connection used for
 * that setup and the assertions, so DATABASE_URL can be a non-superuser app
 * role and the run proves the code's RLS contexts admit its own rows. Self-skips when no database is reachable, like the other
 * integration specs.
 *
 * Proprietary & confidential. NuCRM Enterprise — Property of abetworks.in.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const sent: string[] = [];
const rejected = new Set<string>();
vi.mock('@/lib/email/service', () => ({
  sendEmail: async ({ to }: { to: string }) => {
    // Long enough that two overlapping sweeps really overlap.
    await new Promise((r) => setTimeout(r, 30));
    if (rejected.has(to)) return { success: false, error: 'provider said no' };
    sent.push(to);
    return { success: true, messageId: `m-${sent.length}` };
  },
}));

const crash = { on: false };
vi.mock('@/lib/automation/workflow-action-node', async (orig) => {
  const real = await orig<typeof import('@/lib/automation/workflow-action-node')>();
  return {
    ...real,
    deliverDeferredActions: async (...args: Parameters<typeof real.deliverDeferredActions>) => {
      if (!crash.on) return real.deliverDeferredActions(...args);
      // The process "died" after the commit: nothing is delivered in-process.
      args[1].length = 0;
      return 0;
    },
  };
});

// The real sweepTenants walks every tenant in the database. Other spec files
// running at the same time own tenants (and sweeps) of their own: run the
// sweep body only for this file's tenants, so no file delivers another's rows
// with its own mocked provider.
const scope = vi.hoisted(() => ({ tenants: new Set<string>() }));
vi.mock('@/lib/cron/tenant-scope', async (orig) => {
  const real = await orig<typeof import('@/lib/cron/tenant-scope')>();
  return {
    ...real,
    sweepTenants: (context: string, body: (tenantId: string, userId: string) => Promise<void>) =>
      real.sweepTenants(context, async (tenantId, userId) => {
        if (scope.tenants.has(tenantId)) await body(tenantId, userId);
      }),
  };
});

async function isDatabaseAvailable(): Promise<boolean> {
  const url = process.env.DATABASE_URL;
  if (!url) return false;
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 3000 });
  try {
    const client = await pool.connect();
    const { rows } = await client.query(`SELECT to_regclass('public.workflow_action_outbox') AS t`);
    client.release();
    await pool.end();
    return rows[0]?.t != null;
  } catch {
    await pool.end().catch(() => {});
    return false;
  }
}

const dbAvailable = await isDatabaseAvailable();
const d = dbAvailable ? describe : describe.skip;

d('workflow send outbox, against Postgres (#5304)', () => {
  let pool: Pool;
  const tag = `r4db-outbox-${randomUUID().slice(0, 8)}`;
  let tenantId = '';
  let userId = '';

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.FIXTURE_DATABASE_URL ?? process.env.DATABASE_URL, max: 2 });
    const u = await pool.query(`INSERT INTO users (email) VALUES ($1) RETURNING id`, [`${tag}@example.test`]);
    userId = u.rows[0].id;
    const t = await pool.query(`INSERT INTO tenants (name, slug, owner_id) VALUES ($1, $1, $2) RETURNING id`, [tag, userId]);
    tenantId = t.rows[0].id;
    await pool.query(`INSERT INTO tenant_members (tenant_id, user_id, status) VALUES ($1, $2, 'active')`, [tenantId, userId]);
    scope.tenants.add(tenantId);
  });

  afterAll(async () => {
    if (tenantId) await pool.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    if (userId) await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await pool.end().catch(() => {});
  });

  beforeEach(() => {
    sent.length = 0;
    rejected.clear();
    crash.on = false;
  });

  /** A workflow: trigger -> one send_email per recipient, in a chain. */
  async function workflowSending(recipients: string[]): Promise<string> {
    const nodes = [{ id: 't', type: 'trigger', data: {} },
      ...recipients.map((to, i) => ({ id: `a${i}`, type: 'action_send_email', data: { to, subject: 'hi', body: 'b' } }))];
    const edges = recipients.map((_, i) => ({ id: `e${i}`, source: i === 0 ? 't' : `a${i - 1}`, target: `a${i}` }));
    const w = await pool.query(
      `INSERT INTO workflows (tenant_id, name, status, nodes, edges) VALUES ($1, $2, 'active', $3, $4) RETURNING id`,
      [tenantId, `${tag}-${randomUUID().slice(0, 6)}`, JSON.stringify(nodes), JSON.stringify(edges)],
    );
    return w.rows[0].id;
  }

  async function run(workflowId: string): Promise<string> {
    const { executeWorkflow } = await import('@/lib/automation/workflow-executor');
    const { withPinnedConnection } = await import('@/lib/db/request-connection');
    const { setTenantContext, clearTenantContext } = await import('@/lib/db/rls');
    return withPinnedConnection(async () => {
      await setTenantContext(tenantId, userId);
      try {
        return await executeWorkflow({ tenantId, userId, workflowId });
      } finally {
        await clearTenantContext();
      }
    });
  }

  const later = () => new Date(Date.now() + 11 * 60_000);
  const sweep = async (now: Date) =>
    (await import('@/lib/automation/workflow-outbox-sweep')).deliverStaleWorkflowOutbox(now);

  async function rows(executionId: string) {
    return (await pool.query(
      `SELECT status, claimed_by, error FROM workflow_action_outbox WHERE execution_id = $1 ORDER BY created_at`,
      [executionId],
    )).rows as Array<{ status: string; claimed_by: string | null; error: string | null }>;
  }
  async function execution(executionId: string) {
    return (await pool.query(
      `SELECT status, error_message, metadata FROM workflow_executions WHERE id = $1`, [executionId],
    )).rows[0] as { status: string; error_message: string | null; metadata: Record<string, unknown> | null };
  }

  it('normal path: sends once after commit, marks the row sent, completes the run; the sweep adds nothing', async () => {
    const to = `${tag}-inline@example.test`;
    const id = await run(await workflowSending([to]));
    expect(sent).toEqual([to]);
    expect(await rows(id)).toEqual([{ status: 'sent', claimed_by: 'inline', error: null }]);
    const exec = await execution(id);
    expect(exec.status).toBe('completed');
    expect(exec.metadata?.['finish']).toBeUndefined();

    const s = await sweep(later());
    expect(s.tenantsFailed).toBe(0);
    expect(sent).toEqual([to]);
  });

  it('crash after commit: the row survives, and the sweep delivers it exactly once and finishes the run', async () => {
    const to = `${tag}-crash@example.test`;
    crash.on = true;
    const id = await run(await workflowSending([to]));
    crash.on = false;
    expect(sent).toEqual([]);
    expect(await rows(id)).toEqual([{ status: 'pending', claimed_by: null, error: null }]);
    const before = await execution(id);
    expect(before.status).toBe('running');
    expect(before.metadata?.['finish']).toBeTruthy();

    // Not yet stale: left alone.
    await sweep(new Date());
    expect(sent).toEqual([]);

    const s = await sweep(later());
    expect(s.tenantsFailed).toBe(0);
    expect(sent).toEqual([to]);
    expect(await rows(id)).toEqual([{ status: 'sent', claimed_by: 'sweep', error: null }]);
    const after = await execution(id);
    expect(after.status).toBe('completed');
    expect(after.metadata?.['finish']).toBeUndefined();
    const logs = await pool.query(`SELECT status FROM workflow_action_logs WHERE execution_id = $1`, [id]);
    expect(logs.rows.map((r) => r.status)).toEqual(['success']);

    await sweep(later());
    expect(sent).toEqual([to]);
  });

  it('two concurrent sweeps send each row exactly once', async () => {
    const recipients = Array.from({ length: 6 }, (_, i) => `${tag}-race${i}@example.test`);
    crash.on = true;
    const id = await run(await workflowSending(recipients));
    crash.on = false;
    expect((await rows(id)).map((r) => r.status)).toEqual(Array(6).fill('pending'));

    const now = later();
    const [a, b] = await Promise.all([sweep(now), sweep(now)]);
    expect(a.tenantsFailed + b.tenantsFailed).toBe(0);
    expect([...sent].sort()).toEqual([...recipients].sort());
    expect(a.sent + b.sent).toBe(6);
    expect(a.finalised + b.finalised).toBe(1);
    expect((await rows(id)).map((r) => r.status)).toEqual(Array(6).fill('sent'));
    expect((await execution(id)).status).toBe('completed');
  });

  it('a send that fails in the sweep fails the run, naming the action', async () => {
    const ok = `${tag}-ok@example.test`;
    const bad = `${tag}-bad@example.test`;
    rejected.add(bad);
    crash.on = true;
    const id = await run(await workflowSending([ok, bad]));
    crash.on = false;

    await sweep(later());
    expect(sent).toEqual([ok]);
    expect((await rows(id)).map((r) => r.status)).toEqual(['sent', 'failed']);
    const exec = await execution(id);
    expect(exec.status).toBe('failed');
    expect(exec.error_message).toBe('1 action(s) failed: send_email: provider said no');
  });
});
