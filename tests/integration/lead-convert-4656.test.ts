/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4656 acceptance: lead → contact/deal conversion against a real Postgres.
 *
 * The bug: the quota lock query was `tenants LEFT JOIN plans ... FOR UPDATE`,
 * which Postgres rejects ("FOR UPDATE cannot be applied to the nullable side
 * of an outer join"). The error was swallowed by a catch meant for mocks, but
 * the transaction was already aborted, so every following statement failed
 * with 25P02 and the route answered 500 for every conversion.
 *
 * The fix (#4665) locks only the tenants row, with plan limits as scalar
 * subqueries. This test proves the three shapes the issue names, on the real
 * engine (unit tests mock the tx and cannot see a 25P02):
 *   1. convert without a deal → ok, contact created;
 *   2. convert with a deal    → ok, deal created and counters bumped;
 *   3. quota exhausted        → contact_limit_reached, never a thrown 500,
 *      and the connection is still usable afterwards (no aborted tx).
 *
 * Self-skips when no database is reachable, like the other integration suites.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

async function isDatabaseAvailable(): Promise<boolean> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return false;
  const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 3000 });
  try {
    const client = await pool.connect();
    client.release();
    await pool.end();
    return true;
  } catch {
    await pool.end().catch(() => {});
    return false;
  }
}

const dbAvailable = await isDatabaseAvailable();
const d = dbAvailable ? describe : describe.skip;

const RUN = `${Date.now()}-${randomUUID().slice(0, 8)}`;
const TENANT = randomUUID();
const TENANT_QUOTA = randomUUID();
const ACTOR = randomUUID();
const PIPELINE = randomUUID();
const STAGE = randomUUID();
const PLAN_FREE = `free-${RUN}`;
const PLAN_ZERO = `zero-${RUN}`;

const LEAD_NO_DEAL = randomUUID();
const LEAD_WITH_DEAL = randomUUID();
const LEAD_QUOTA = randomUUID();

d('lead conversion against real Postgres (#4656)', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    // Plans first: tenants.plan_id is a plain string, but the fix reads plans
    // via scalar subqueries, so the rows must exist for limits to resolve.
    await pool.query(
      `INSERT INTO plans (id, name, slug, max_contacts, max_deals) VALUES ($1,'Free','free-' || $3,1000,500), ($2,'Zero','zero-' || $3,0,0)`,
      [PLAN_FREE, PLAN_ZERO, RUN],
    );
    await pool.query(
      `INSERT INTO users (id, email, full_name) VALUES ($1,$2,'Convert Tester')`,
      [ACTOR, `convert-${RUN}@probe.test`],
    );
    await pool.query(
      `INSERT INTO tenants (id, name, slug, plan_id) VALUES ($1,'Convert Probe','convert-${RUN}',$3), ($2,'Convert Quota','convert-q-${RUN}',$4)`,
      [TENANT, TENANT_QUOTA, PLAN_FREE, PLAN_ZERO],
    );
    await pool.query(
      `INSERT INTO pipelines (id, tenant_id, name, is_default) VALUES ($1,$2,'Default',true)`,
      [PIPELINE, TENANT],
    );
    await pool.query(
      `INSERT INTO deal_stages (id, tenant_id, pipeline_id, name, "order") VALUES ($1,$2,$3,'New',0)`,
      [STAGE, TENANT, PIPELINE],
    );
    for (const [leadId, tenantId, email] of [
      [LEAD_NO_DEAL, TENANT, `no-deal-${RUN}@probe.test`],
      [LEAD_WITH_DEAL, TENANT, `with-deal-${RUN}@probe.test`],
      [LEAD_QUOTA, TENANT_QUOTA, `quota-${RUN}@probe.test`],
    ] as const) {
      await pool.query(
        `INSERT INTO leads (id, tenant_id, first_name, last_name, email, company_name, lead_status, assigned_to)
         VALUES ($1,$2,'Ada','Lovelace',$3,'Analytical Engines','qualified',$4)`,
        [leadId, tenantId, email, ACTOR],
      );
    }
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM deals WHERE tenant_id = ANY($1)`, [[TENANT, TENANT_QUOTA]]);
    await pool.query(`DELETE FROM contacts WHERE tenant_id = ANY($1)`, [[TENANT, TENANT_QUOTA]]);
    await pool.query(`DELETE FROM lead_activities WHERE tenant_id = ANY($1)`, [[TENANT, TENANT_QUOTA]]);
    await pool.query(`DELETE FROM activities WHERE tenant_id = ANY($1)`, [[TENANT, TENANT_QUOTA]]);
    // audit_logs is append-only; the purge path is the documented GUC.
    const purge = await pool.connect();
    try {
      await purge.query(`BEGIN`);
      await purge.query(`SET LOCAL app.allow_audit_purge = 'on'`);
      await purge.query(`DELETE FROM audit_logs WHERE tenant_id = ANY($1)`, [[TENANT, TENANT_QUOTA]]);
      await purge.query(`COMMIT`);
    } finally {
      purge.release();
    }
    await pool.query(`DELETE FROM leads WHERE tenant_id = ANY($1)`, [[TENANT, TENANT_QUOTA]]);
    await pool.query(`DELETE FROM deal_stages WHERE tenant_id = ANY($1)`, [[TENANT, TENANT_QUOTA]]);
    await pool.query(`DELETE FROM pipelines WHERE tenant_id = ANY($1)`, [[TENANT, TENANT_QUOTA]]);
    await pool.query(`DELETE FROM tenants WHERE id = ANY($1)`, [[TENANT, TENANT_QUOTA]]);
    await pool.query(`DELETE FROM users WHERE id = $1`, [ACTOR]);
    await pool.query(`DELETE FROM plans WHERE id = ANY($1)`, [[PLAN_FREE, PLAN_ZERO]]);
    await pool.end();
  }, 60_000);

  it('converts a lead to a contact without a deal', async () => {
    const { convertLeadCore } = await import('@/lib/leads/convert');
    const result = await convertLeadCore({
      tenantId: TENANT, actorId: ACTOR, leadId: LEAD_NO_DEAL, enforceLimits: false,
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.dealId).toBeNull();
    const { rows } = await pool.query(
      `SELECT c.id, l.lead_status, l.converted_contact_id FROM contacts c
       JOIN leads l ON l.id = $2 WHERE c.id = $1 AND c.tenant_id = $3`,
      [result.contactId, LEAD_NO_DEAL, TENANT],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].lead_status).toBe('converted');
    expect(rows[0].converted_contact_id).toBe(result.contactId);
  });

  it('converts with a deal and bumps both counters', async () => {
    const { convertLeadCore } = await import('@/lib/leads/convert');
    const before = await pool.query(`SELECT current_contacts, current_deals FROM tenants WHERE id = $1`, [TENANT]);
    const result = await convertLeadCore({
      tenantId: TENANT, actorId: ACTOR, leadId: LEAD_WITH_DEAL,
      createDeal: true, pipelineId: PIPELINE, dealValue: 4200, enforceLimits: false,
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.dealId).toBeTruthy();
    const deal = await pool.query(
      `SELECT id, contact_id, amount, tenant_id FROM deals WHERE id = $1`, [result.dealId],
    );
    expect(deal.rows).toHaveLength(1);
    expect(deal.rows[0].contact_id).toBe(result.contactId);
    expect(deal.rows[0].tenant_id).toBe(TENANT);
    const after = await pool.query(`SELECT current_contacts, current_deals FROM tenants WHERE id = $1`, [TENANT]);
    expect(after.rows[0].current_contacts).toBe((before.rows[0].current_contacts ?? 0) + 1);
    expect(after.rows[0].current_deals).toBe((before.rows[0].current_deals ?? 0) + 1);
  });

  it('refuses on an exhausted quota without aborting the transaction', async () => {
    const { convertLeadCore } = await import('@/lib/leads/convert');
    const result = await convertLeadCore({
      tenantId: TENANT_QUOTA, actorId: ACTOR, leadId: LEAD_QUOTA, enforceLimits: true,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('contact_limit_reached');
    // The old bug left the transaction aborted (25P02): any later statement on
    // that connection failed. The pool's next query must still succeed.
    const alive = await pool.query(`SELECT 1 AS ok`);
    expect(alive.rows[0].ok).toBe(1);
    const { rows } = await pool.query(`SELECT lead_status FROM leads WHERE id = $1`, [LEAD_QUOTA]);
    expect(rows[0].lead_status).toBe('qualified');
  });
});
