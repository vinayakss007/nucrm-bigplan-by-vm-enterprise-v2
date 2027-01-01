/**
 * #5377 — rules-engine sends in the workflow outbox (0167), against a real Postgres.
 *
 * Drives the real rules engine (evaluateAutomations), outbox and sweep
 * (deliverStaleWorkflowOutbox). Only the email provider is mocked (it counts
 * sends), plus a switch that drops the in-process post-commit delivery to
 * stand in for a process that died right after the rule's commit. Proves:
 *   - the normal path sends once after the commit, marks the row sent, writes
 *     'success', and the sweep adds nothing;
 *   - the crash case: the committed row survives with the run 'running', the
 *     sweep leaves it alone until OUTBOX_SWEEP_AFTER_MS, then sends it exactly
 *     once and writes the run's final status;
 *   - two sweeps running at once send each row exactly once and finalise once;
 *   - an action that failed inside the transaction and a send the sweep could
 *     not deliver both reach the run's error_message;
 *   - the CHECK refuses a row with both run ids or neither;
 *   - a sweep for another tenant leaves this tenant's rows alone, even on a
 *     connection that bypasses RLS (CI's superuser). Before the fix it claimed
 *     and sent them, then finalised the run under the wrong tenant, so the run
 *     stayed 'running' forever (the flake of the concurrent-sweeps case).
 *
 * The sweep body runs only for this file's tenants (sweepTenants is wrapped),
 * so concurrent spec files do not deliver each other's rows.
 *
 * Creates its own tenants, user and rules (unique names) and deletes them
 * afterwards. FIXTURE_DATABASE_URL, when set, is the owner connection used for
 * that setup and the assertions, so DATABASE_URL can be a non-superuser app
 * role. Self-skips when no database is reachable, like the other integration
 * specs.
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
vi.mock('@/lib/automation/rule-sends', async (orig) => {
  const real = await orig<typeof import('@/lib/automation/rule-sends')>();
  return {
    ...real,
    deliverRuleSends: async (...args: Parameters<typeof real.deliverRuleSends>) => {
      // The process "died" after the commit: nothing is delivered in-process.
      if (crash.on) return;
      return real.deliverRuleSends(...args);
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
    const { rows } = await client.query(
      `SELECT 1 AS ok FROM information_schema.columns WHERE table_name = 'workflow_action_outbox' AND column_name = 'automation_run_id'`,
    );
    client.release();
    await pool.end();
    return rows.length === 1;
  } catch {
    await pool.end().catch(() => {});
    return false;
  }
}

const dbAvailable = await isDatabaseAvailable();
const d = dbAvailable ? describe : describe.skip;

d('rules-engine send outbox, against Postgres (#5377)', () => {
  let pool: Pool;
  const tag = `r8migr-5377-${randomUUID().slice(0, 8)}`;
  let tenantId = '';
  let otherTenantId = '';
  let userId = '';

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.FIXTURE_DATABASE_URL ?? process.env.DATABASE_URL, max: 2 });
    const u = await pool.query(`INSERT INTO users (email) VALUES ($1) RETURNING id`, [`${tag}@example.test`]);
    userId = u.rows[0].id;
    const t = await pool.query(`INSERT INTO tenants (name, slug, owner_id) VALUES ($1, $1, $2) RETURNING id`, [tag, userId]);
    tenantId = t.rows[0].id;
    await pool.query(`INSERT INTO tenant_members (tenant_id, user_id, status) VALUES ($1, $2, 'active')`, [tenantId, userId]);
    scope.tenants.add(tenantId);
    const o = await pool.query(`INSERT INTO tenants (name, slug, owner_id) VALUES ($1, $1, $2) RETURNING id`, [`${tag}-other`, userId]);
    otherTenantId = o.rows[0].id;
    await pool.query(`INSERT INTO tenant_members (tenant_id, user_id, status) VALUES ($1, $2, 'active')`, [otherTenantId, userId]);
    scope.tenants.add(otherTenantId);
  });

  afterAll(async () => {
    if (tenantId) await pool.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    if (otherTenantId) await pool.query(`DELETE FROM tenants WHERE id = $1`, [otherTenantId]);
    if (userId) await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await pool.end().catch(() => {});
  });

  beforeEach(async () => {
    sent.length = 0;
    rejected.clear();
    crash.on = false;
    // One active rule per test: the previous test's rule must not fire again.
    await pool.query(`UPDATE automations SET is_active = false WHERE tenant_id = $1`, [tenantId]);
  });

  const mine = () => sent.filter((to) => to.startsWith(tag));

  /** An active contact.created rule: one send_email per recipient, plus `extra` actions first. */
  async function ruleSending(recipients: string[], extra: Array<Record<string, unknown>> = []): Promise<string> {
    const actions = [...extra, ...recipients.map((to) => ({ type: 'send_email', config: { to, subject: 'hi', body: 'b' } }))];
    const a = await pool.query(
      `INSERT INTO automations (tenant_id, name, trigger_type, is_active, conditions, actions)
       VALUES ($1, $2, 'contact.created', true, '[]'::jsonb, $3) RETURNING id`,
      [tenantId, `${tag}-${randomUUID().slice(0, 6)}`, JSON.stringify(actions)],
    );
    return a.rows[0].id;
  }

  /** Fire the rule; returns its automation_runs id. */
  async function fire(automationId: string): Promise<string> {
    const { evaluateAutomations } = await import('@/lib/automation/engine');
    await evaluateAutomations({ tenantId, userId, event: 'contact.created', data: { first_name: 'Ada' } });
    const r = await pool.query(`SELECT id FROM automation_runs WHERE automation_id = $1`, [automationId]);
    expect(r.rows).toHaveLength(1);
    return r.rows[0].id;
  }

  const later = () => new Date(Date.now() + 11 * 60_000);
  const sweep = async (now: Date) =>
    (await import('@/lib/automation/workflow-outbox-sweep')).deliverStaleWorkflowOutbox(now);

  async function rows(runId: string) {
    return (await pool.query(
      `SELECT status, claimed_by, error, execution_id FROM workflow_action_outbox WHERE automation_run_id = $1 ORDER BY created_at`,
      [runId],
    )).rows as Array<{ status: string; claimed_by: string | null; error: string | null; execution_id: string | null }>;
  }
  async function run(runId: string) {
    return (await pool.query(`SELECT status, error_message FROM automation_runs WHERE id = $1`, [runId]))
      .rows[0] as { status: string; error_message: string | null };
  }

  it('normal path: sends once after commit, marks the row sent, writes success; the sweep adds nothing', async () => {
    const to = `${tag}-inline@example.test`;
    const id = await fire(await ruleSending([to]));
    expect(mine()).toEqual([to]);
    expect(await rows(id)).toEqual([{ status: 'sent', claimed_by: 'inline', error: null, execution_id: null }]);
    expect(await run(id)).toEqual({ status: 'success', error_message: null });

    const s = await sweep(later());
    expect(s.tenantsFailed).toBe(0);
    expect(mine()).toEqual([to]);
  });

  it('crash after commit: the row survives, and the sweep delivers it exactly once and finishes the run', async () => {
    const to = `${tag}-crash@example.test`;
    crash.on = true;
    const id = await fire(await ruleSending([to]));
    crash.on = false;
    expect(mine()).toEqual([]);
    expect(await rows(id)).toEqual([{ status: 'pending', claimed_by: null, error: null, execution_id: null }]);
    expect((await run(id)).status).toBe('running');

    // Not yet stale: left alone.
    await sweep(new Date());
    expect(mine()).toEqual([]);
    expect((await run(id)).status).toBe('running');

    const s = await sweep(later());
    expect(s.tenantsFailed).toBe(0);
    expect(mine()).toEqual([to]);
    expect(await rows(id)).toEqual([{ status: 'sent', claimed_by: 'sweep', error: null, execution_id: null }]);
    expect(await run(id)).toEqual({ status: 'success', error_message: null });

    await sweep(later());
    expect(mine()).toEqual([to]);
  });

  it('two concurrent sweeps send each row exactly once and finalise the run once', async () => {
    const recipients = Array.from({ length: 6 }, (_, i) => `${tag}-race${i}@example.test`);
    crash.on = true;
    const id = await fire(await ruleSending(recipients));
    crash.on = false;
    expect((await rows(id)).map((r) => r.status)).toEqual(Array(6).fill('pending'));

    const now = later();
    const [a, b] = await Promise.all([sweep(now), sweep(now)]);
    expect(a.tenantsFailed + b.tenantsFailed).toBe(0);
    expect([...mine()].sort()).toEqual([...recipients].sort());
    expect(mine()).toHaveLength(6);
    const claims = (await rows(id)).map((r) => r.claimed_by);
    expect(claims).toEqual(Array(6).fill('sweep'));
    expect((await rows(id)).map((r) => r.status)).toEqual(Array(6).fill('sent'));
    expect(await run(id)).toEqual({ status: 'success', error_message: null });
  });

  it('a sweep for another tenant leaves this tenant\'s rows alone, and this tenant\'s sweep finalises the run', async () => {
    const recipients = [`${tag}-scope0@example.test`, `${tag}-scope1@example.test`];
    crash.on = true;
    const id = await fire(await ruleSending(recipients));
    crash.on = false;
    const { sweepTenantOutbox, emptyOutboxSweep } = await import('@/lib/automation/workflow-outbox-sweep');

    // The other tenant's pass, called directly so its timing is fixed. On an
    // RLS-bypassing connection it used to claim and send both rows, then try
    // to finalise the run under its own tenant id, which matched nothing.
    const other = emptyOutboxSweep();
    await sweepTenantOutbox(otherTenantId, userId, later(), other);
    expect(other).toMatchObject({ sent: 0, failed: 0, lostClaims: 0, stuck: 0, finalised: 0 });
    expect(mine()).toEqual([]);
    expect((await rows(id)).map((r) => r.status)).toEqual(['pending', 'pending']);

    const own = emptyOutboxSweep();
    await sweepTenantOutbox(tenantId, userId, later(), own);
    expect(own).toMatchObject({ sent: 2, finalised: 1 });
    expect([...mine()].sort()).toEqual([...recipients].sort());
    expect(await run(id)).toEqual({ status: 'success', error_message: null });
  });

  it('an in-transaction failure and a send the sweep could not deliver both reach the run', async () => {
    const ok = `${tag}-ok@example.test`;
    const bad = `${tag}-bad@example.test`;
    rejected.add(bad);
    crash.on = true;
    // fire_webhook with no url fails inside the rule's transaction (#3131).
    const id = await fire(await ruleSending([ok, bad], [{ type: 'fire_webhook', config: {} }]));
    crash.on = false;
    expect(await run(id)).toEqual({ status: 'running', error_message: 'fire_webhook: no url configured' });

    await sweep(later());
    expect(mine()).toEqual([ok]);
    expect((await rows(id)).map((r) => r.status)).toEqual(['sent', 'failed']);
    expect(await run(id)).toEqual({
      status: 'failed',
      error_message: 'fire_webhook: no url configured; send_email: provider said no',
    });
  });

  it('refuses an outbox row with both run ids, or neither', async () => {
    const runId = (await pool.query(
      `INSERT INTO automation_runs (tenant_id, status) VALUES ($1, 'running') RETURNING id`, [tenantId],
    )).rows[0].id;
    const wf = (await pool.query(
      `INSERT INTO workflows (tenant_id, name, status, nodes, edges) VALUES ($1, $2, 'active', '[]', '[]') RETURNING id`,
      [tenantId, `${tag}-wf`],
    )).rows[0].id;
    const exec = (await pool.query(
      `INSERT INTO workflow_executions (tenant_id, workflow_id, status) VALUES ($1, $2, 'running') RETURNING id`,
      [tenantId, wf],
    )).rows[0].id;
    const insert = (executionId: string | null, automationRunId: string | null) => pool.query(
      `INSERT INTO workflow_action_outbox (tenant_id, execution_id, automation_run_id, action_type, payload)
       VALUES ($1, $2, $3, 'send_email', '{}'::jsonb)`,
      [tenantId, executionId, automationRunId],
    );
    await expect(insert(exec, runId)).rejects.toThrow(/chk_workflow_action_outbox_one_run/);
    await expect(insert(null, null)).rejects.toThrow(/chk_workflow_action_outbox_one_run/);
    await expect(insert(null, runId)).resolves.toBeDefined();

    // The row goes with its run (ON DELETE cascade).
    await pool.query(`DELETE FROM automation_runs WHERE id = $1`, [runId]);
    expect(await rows(runId)).toEqual([]);
  });
});
