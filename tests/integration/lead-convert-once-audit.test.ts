/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #11: two conversions of the same lead at once created two deals (and,
 * for a legacy lead without contact_id, two contacts). The "already converted"
 * check ran before the transaction, and the tenant row lock only queued the two.
 * The conversion now locks the lead row first and re-checks it, so the second
 * conversion answers `already_converted` with the first one's ids.
 *
 * Runs against a real Postgres (row locks cannot be mocked). Self-skips when no
 * database is reachable, like the other integration suites.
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
const ACTOR = randomUUID();
const PIPELINE = randomUUID();
const STAGE = randomUUID();
const PLAN = `once-${RUN}`;
const CONTACT = randomUUID();
const LEAD_LINKED = randomUUID();
const LEAD_LEGACY = randomUUID();

d('a lead converts once under concurrent requests (finder3 #11)', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query(
      `INSERT INTO plans (id, name, slug, max_contacts, max_deals) VALUES ($1,'Once',$1,1000,500)`, [PLAN],
    );
    await pool.query(`INSERT INTO users (id, email, full_name) VALUES ($1,$2,'Once Tester')`, [ACTOR, `once-${RUN}@probe.test`]);
    await pool.query(`INSERT INTO tenants (id, name, slug, plan_id) VALUES ($1,'Convert Once',$2,$3)`, [TENANT, `convert-once-${RUN}`, PLAN]);
    await pool.query(`INSERT INTO pipelines (id, tenant_id, name, is_default) VALUES ($1,$2,'Default',true)`, [PIPELINE, TENANT]);
    await pool.query(
      `INSERT INTO deal_stages (id, tenant_id, pipeline_id, name, "order") VALUES ($1,$2,$3,'New',0)`, [STAGE, TENANT, PIPELINE],
    );
    await pool.query(
      `INSERT INTO contacts (id, tenant_id, first_name, last_name, email) VALUES ($1,$2,'Grace','Hopper',$3)`,
      [CONTACT, TENANT, `linked-${RUN}@probe.test`],
    );
    await pool.query(
      `INSERT INTO leads (id, tenant_id, first_name, last_name, email, company_name, lead_status, assigned_to, contact_id)
       VALUES ($1,$2,'Grace','Hopper',$3,'Navy','qualified',$4,$5),
              ($6,$2,'Ada','Lovelace',$7,NULL,'qualified',$4,NULL)`,
      [LEAD_LINKED, TENANT, `linked-${RUN}@probe.test`, ACTOR, CONTACT, LEAD_LEGACY, `legacy-${RUN}@probe.test`],
    );
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM deals WHERE tenant_id = $1`, [TENANT]);
    await pool.query(`DELETE FROM lead_activities WHERE tenant_id = $1`, [TENANT]);
    await pool.query(`DELETE FROM activities WHERE tenant_id = $1`, [TENANT]);
    await pool.query(`DELETE FROM leads WHERE tenant_id = $1`, [TENANT]);
    await pool.query(`DELETE FROM contacts WHERE tenant_id = $1`, [TENANT]);
    const purge = await pool.connect();
    try {
      await purge.query(`BEGIN`);
      await purge.query(`SET LOCAL app.allow_audit_purge = 'on'`);
      await purge.query(`DELETE FROM audit_logs WHERE tenant_id = $1`, [TENANT]);
      await purge.query(`COMMIT`);
    } finally {
      purge.release();
    }
    await pool.query(`DELETE FROM notifications WHERE tenant_id = $1`, [TENANT]).catch(() => undefined);
    await pool.query(`DELETE FROM deal_stages WHERE tenant_id = $1`, [TENANT]);
    await pool.query(`DELETE FROM pipelines WHERE tenant_id = $1`, [TENANT]);
    await pool.query(`DELETE FROM tenants WHERE id = $1`, [TENANT]);
    await pool.query(`DELETE FROM users WHERE id = $1`, [ACTOR]);
    await pool.query(`DELETE FROM plans WHERE id = $1`, [PLAN]);
    await pool.end();
  }, 60_000);

  for (const [label, leadId] of [['linked contact', LEAD_LINKED], ['legacy (no contact_id)', LEAD_LEGACY]] as const) {
    it(`two concurrent conversions of a ${label} lead create one deal and one contact`, async () => {
      const { convertLeadCore } = await import('@/lib/leads/convert');
      const before = await pool.query(`SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1`, [TENANT]);
      const run = () => convertLeadCore({
        tenantId: TENANT, actorId: ACTOR, leadId, createDeal: true, pipelineId: PIPELINE, dealValue: 100, enforceLimits: true,
      });
      const results = await Promise.all([run(), run()]);

      const won = results.filter((r) => r.ok);
      const lost = results.filter((r) => !r.ok);
      expect(won, JSON.stringify(results)).toHaveLength(1);
      expect(lost).toHaveLength(1);
      const first = won[0]!;
      const second = lost[0]!;
      if (!first.ok || second.ok) return;
      expect(second.reason).toBe('already_converted');
      if (second.reason !== 'already_converted') return;
      // The loser answers with the winner's ids (the route sends them in its 409).
      expect(second.contactId).toBe(first.contactId);
      expect(second.dealId).toBe(first.dealId);

      const dealsFor = await pool.query(
        `SELECT id FROM deals WHERE tenant_id = $1 AND metadata->>'source_lead_id' = $2`, [TENANT, leadId],
      );
      expect(dealsFor.rows.map((r) => r.id)).toEqual([first.dealId]);
      const after = await pool.query(`SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1`, [TENANT]);
      expect(after.rows[0].n - before.rows[0].n).toBe(leadId === LEAD_LEGACY ? 1 : 0);

      // A later attempt (the sequential path) also carries both ids.
      const again = await run();
      expect(again).toEqual({ ok: false, reason: 'already_converted', contactId: first.contactId, dealId: first.dealId });
    }, 60_000);
  }
});
