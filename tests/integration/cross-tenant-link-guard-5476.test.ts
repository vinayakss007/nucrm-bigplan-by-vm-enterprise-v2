/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5476 acceptance: a row of workspace B cannot link to workspace A's records.
 *
 * Migration 0172's enforce_same_tenant_links() triggers run on every write
 * path, so this drives them with plain SQL, the way any route, worker or
 * script would reach the table:
 *   - as a NOSUPERUSER NOBYPASSRLS role inside workspace B's RLS context (the
 *     app pool's shape), and
 *   - as the login role with no GUCs (the owner / worker shape),
 * and asserts: same-workspace links and NULL links pass; a cross-workspace
 * link on INSERT or UPDATE fails with 23503 / same_tenant_link naming the
 * column; a nonexistent id fails with the same text; an UPDATE that does not
 * write a link column passes; the function's super-admin marker does not leak
 * into the caller's transaction; and the API maps the real pg error to
 * 400 "Invalid reference: <column>".
 *
 * The 11 links #5481's 0169 covers with composite (tenant_id, <link>) FKs
 * (deals, contacts, and the contact/company/deal links of leads, tasks and
 * activities) have no trigger; the last block checks that those FKs, not a
 * trigger, refuse them, and that the API names the field for both sources.
 *
 * CI provisions the triggers through scripts/apply-rls-ci.mjs (0172 matches its
 * CREATE TRIGGER / SECURITY DEFINER content test). db:sync builds only the
 * (tenant_id, id) keys of 0169, not its FKs (drizzle/schema does not declare
 * them), so the composite-FK checks run only on a database that has them (a
 * migration-built one). Adding them here took table locks that deadlocked the
 * integration files CI runs in parallel. Self-skips without a database.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import {
  ensureRlsProbeRole,
  probeRoleClientFromPool,
  releaseRlsProbeRole,
  type ProbeRoleHandle,
} from '../helpers/rls-probe-role';
import { clientErrorFromDbCode, TENANT_SCOPED_LINK_FKS } from '@/lib/api/db-client-error';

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

const PROBE_ROLE = 'same_tenant_link_probe_5476';
const RUN = `${Date.now()}-${randomUUID().slice(0, 8)}`;
const A = randomUUID();
const B = randomUUID();
const ids = {
  pipelineA: randomUUID(), stageA: randomUUID(), pipelineB: randomUUID(), stageB: randomUUID(),
  contactA: randomUUID(), contactB: randomUUID(), companyA: randomUUID(), companyB: randomUUID(),
  dealA: randomUUID(), dealB: randomUUID(), leadA: randomUUID(), leadB: randomUUID(), taskB: randomUUID(),
};

type PgError = Error & { code?: string; constraint?: string; column?: string };

async function refusal(client: PoolClient, text: string, params: unknown[]): Promise<PgError> {
  // A savepoint keeps the surrounding transaction usable after the expected error.
  await client.query('SAVEPOINT link_probe');
  try {
    await client.query(text, params);
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT link_probe');
    return err as PgError;
  }
  await client.query('RELEASE SAVEPOINT link_probe');
  throw new Error(`expected a refusal for: ${text}`);
}

/** Refused by 0172's trigger. */
function expectLinkRefusal(err: PgError, column: string): void {
  expect(err.code).toBe('23503');
  expect(err.constraint).toBe('same_tenant_link');
  expect(err.column).toBe(column);
  expect(err.message).toBe(`${column} does not reference a record in this workspace`);
}


/**
 * Make sure 0169's composite FKs exist in this transaction: a db:sync-built
 * database has only their (tenant_id, id) keys, so add them here (rolled back
 * with the transaction). Must run before any SET LOCAL ROLE.
 */
/** True when the database has #5481's 0169 composite FKs (a migrate-built database). */
async function hasCompositeFks(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM pg_constraint WHERE conname = ANY($1::text[])`,
    [Object.keys(TENANT_SCOPED_LINK_FKS)],
  );
  return rows[0].n === Object.keys(TENANT_SCOPED_LINK_FKS).length;
}

/** Refused by one of #5481's 0169 composite FKs (no trigger on that link). */
function expectCompositeFkRefusal(err: PgError, constraint: string): void {
  expect(err.code).toBe('23503');
  expect(err.constraint).toBe(constraint);
}

d('same-workspace links (#5476, 0172 triggers + 0169 composite FKs)', () => {
  let pool: Pool;
  let probe: ProbeRoleHandle | undefined;
  let compositeFks = false;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE '%\\_same\\_tenant\\_links' AND NOT tgisinternal`,
    );
    expect(rows[0].n, 'migration 0172 is not applied (run scripts/apply-rls-ci.mjs or db:migrate)').toBe(46);

    compositeFks = await hasCompositeFks(pool);
    probe = await ensureRlsProbeRole(probeRoleClientFromPool(pool), PROBE_ROLE);
    await pool.query(
      `INSERT INTO tenants (id, name, slug) VALUES ($1, 'Link A', $3), ($2, 'Link B', $4)`,
      [A, B, `link-a-${RUN}`, `link-b-${RUN}`],
    );
    for (const [pipeline, stage, tenant] of [[ids.pipelineA, ids.stageA, A], [ids.pipelineB, ids.stageB, B]]) {
      await pool.query(`INSERT INTO pipelines (id, tenant_id, name) VALUES ($1, $2, 'P')`, [pipeline, tenant]);
      await pool.query(`INSERT INTO deal_stages (id, tenant_id, pipeline_id, name) VALUES ($1, $2, $3, 'S')`, [stage, tenant, pipeline]);
    }
    await pool.query(
      `INSERT INTO contacts (id, tenant_id, first_name) VALUES ($1, $2, 'Ann'), ($3, $4, 'Bob')`,
      [ids.contactA, A, ids.contactB, B],
    );
    await pool.query(
      `INSERT INTO companies (id, tenant_id, name) VALUES ($1, $2, 'A Co'), ($3, $4, 'B Co')`,
      [ids.companyA, A, ids.companyB, B],
    );
    await pool.query(
      `INSERT INTO deals (id, tenant_id, stage_id, title) VALUES ($1, $2, $3, 'A deal'), ($4, $5, $6, 'B deal')`,
      [ids.dealA, A, ids.stageA, ids.dealB, B, ids.stageB],
    );
    await pool.query(
      `INSERT INTO leads (id, tenant_id, first_name) VALUES ($1, $2, 'Al'), ($3, $4, 'Bea')`,
      [ids.leadA, A, ids.leadB, B],
    );
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    const tenants = [A, B];
    for (const table of ['tasks', 'leads', 'deals', 'companies', 'contacts', 'deal_stages', 'pipelines']) {
      await pool.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1)`, [tenants]).catch(() => {});
    }
    await pool.query(`DELETE FROM tenants WHERE id = ANY($1)`, [tenants]).catch(() => {});
    const leaks = probe ? await releaseRlsProbeRole(probeRoleClientFromPool(pool), probe) : [];
    await pool.end().catch(() => {});
    for (const leak of leaks) console.warn(`[same-tenant-links] could not unwind the probe role: ${leak}`);
  }, 60_000);

  /** Workspace B's app-pool shape: NOBYPASSRLS role, app.current_tenant = B. */
  async function asTenantB<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('RESET ROLE');
      await client.query('RESET ALL');
      await client.query('BEGIN');
      try {
        await client.query(`SET LOCAL ROLE ${PROBE_ROLE}`);
        await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [B]);
        return await fn(client);
      } finally {
        await client.query('ROLLBACK');
      }
    } finally {
      await client.query('RESET ROLE').catch(() => {});
      client.release();
    }
  }

  /** The login role with no GUCs (owner / worker shape). */
  async function asOwner<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('RESET ROLE');
      await client.query('RESET ALL');
      await client.query('BEGIN');
      try {
        return await fn(client);
      } finally {
        await client.query('ROLLBACK');
      }
    } finally {
      client.release();
    }
  }

  // invoices.contact_id / company_id and tasks.lead_id are trigger-guarded (0172).
  const insertInvoice =
    `INSERT INTO invoices (tenant_id, invoice_number, issue_date, contact_id, company_id) VALUES ($1, 'probe-' || gen_random_uuid(), CURRENT_DATE, $2, $3)`;
  // deals.contact_id / company_id are guarded by 0169's composite FKs only.
  const insertDeal = `INSERT INTO deals (tenant_id, stage_id, title, contact_id, company_id) VALUES ($1, $2, 'probe', $3, $4)`;

  for (const [label, run] of [['NOBYPASSRLS role in B', asTenantB], ['owner without GUCs', asOwner]] as const) {
    describe(label, () => {
      it('accepts same-workspace and NULL links', async () => {
        await run(async (c) => {
          await c.query(insertInvoice, [B, ids.contactB, ids.companyB]);
          await c.query(insertInvoice, [B, null, null]);
          await c.query(`INSERT INTO tasks (tenant_id, title, lead_id, deal_id) VALUES ($1, 'ok', $2, $3)`, [B, ids.leadB, ids.dealB]);
          await c.query(`UPDATE leads SET converted_contact_id = $2 WHERE id = $1`, [ids.leadB, ids.contactB]);
          await c.query(insertDeal, [B, ids.stageB, ids.contactB, ids.companyB]);
        });
      });

      it('the trigger refuses a cross-workspace link on INSERT with 23503 naming the column', async () => {
        await run(async (c) => {
          expectLinkRefusal(await refusal(c, insertInvoice, [B, ids.contactA, null]), 'contact_id');
          expectLinkRefusal(await refusal(c, insertInvoice, [B, ids.contactB, ids.companyA]), 'company_id');
          expectLinkRefusal(
            await refusal(c, `INSERT INTO tasks (tenant_id, title, lead_id) VALUES ($1, 'x', $2)`, [B, ids.leadA]),
            'lead_id',
          );
          expectLinkRefusal(
            await refusal(c, `INSERT INTO leads (tenant_id, first_name, converted_contact_id) VALUES ($1, 'x', $2)`, [B, ids.contactA]),
            'converted_contact_id',
          );
        });
      });

      it('the trigger refuses a nonexistent id with the same text (no existence oracle)', async () => {
        await run(async (c) => {
          expectLinkRefusal(
            await refusal(c, `INSERT INTO tasks (tenant_id, title, lead_id) VALUES ($1, 'x', $2)`, [B, randomUUID()]),
            'lead_id',
          );
        });
      });

      it('the trigger refuses a cross-workspace link on UPDATE and passes updates that leave links alone', async () => {
        await run(async (c) => {
          await c.query(`INSERT INTO tasks (id, tenant_id, title, lead_id) VALUES ($1, $2, 't', $3)`, [ids.taskB, B, ids.leadB]);
          expectLinkRefusal(await refusal(c, `UPDATE tasks SET lead_id = $2 WHERE id = $1`, [ids.taskB, ids.leadA]), 'lead_id');
          expect((await c.query(`UPDATE tasks SET title = 'renamed' WHERE id = $1`, [ids.taskB])).rowCount).toBe(1);
          expect((await c.query(`UPDATE tasks SET lead_id = lead_id WHERE id = $1`, [ids.taskB])).rowCount).toBe(1);
          expect((await c.query(`UPDATE tasks SET lead_id = NULL WHERE id = $1`, [ids.taskB])).rowCount).toBe(1);
        });
      });

      it("#5481's composite FKs, not a trigger, refuse the links 0172 leaves to them", async (t) => {
        if (!compositeFks) t.skip(); // db:sync build: no 0169 FKs, and no DDL on a shared database
        await run(async (c) => {
          expectCompositeFkRefusal(await refusal(c, insertDeal, [B, ids.stageB, ids.contactA, null]), 'deals_tenant_contact_id_fk');
          expectCompositeFkRefusal(await refusal(c, insertDeal, [B, ids.stageB, null, ids.companyA]), 'deals_tenant_company_id_fk');
          expectCompositeFkRefusal(
            await refusal(c, `INSERT INTO contacts (tenant_id, first_name, company_id) VALUES ($1, 'x', $2)`, [B, ids.companyA]),
            'contacts_tenant_company_id_fk',
          );
          expectCompositeFkRefusal(
            await refusal(c, `INSERT INTO tasks (tenant_id, title, deal_id) VALUES ($1, 'x', $2)`, [B, ids.dealA]),
            'tasks_tenant_deal_id_fk',
          );
        });
      });
    });
  }

  it('puts no trigger on deals or contacts (all their links are composite-FK guarded)', async () => {
    const { rows } = await pool.query(
      `SELECT tgrelid::regclass::text AS t FROM pg_trigger
        WHERE tgname LIKE '%\\_same\\_tenant\\_links' AND NOT tgisinternal
          AND tgrelid IN ('public.deals'::regclass, 'public.contacts'::regclass)`,
    );
    expect(rows).toEqual([]);
  });

  it('does not leak the super-admin marker into the caller and keeps RLS in force', async () => {
    await asTenantB(async (c) => {
      await c.query(`INSERT INTO tasks (tenant_id, title, lead_id) VALUES ($1, 'leak?', $2)`, [B, ids.leadB]);
      const { rows } = await c.query(
        `SELECT NULLIF(current_setting('app.is_super_admin', true), '') AS marker,
                (SELECT count(*)::int FROM contacts WHERE id = $1) AS visible_a`,
        [ids.contactA],
      );
      expect(rows[0]).toEqual({ marker: null, visible_a: 0 });
    });
  });

  it('maps both real refusals to 400 naming the field', async () => {
    await asTenantB(async (c) => {
      const byTrigger = await refusal(c, insertInvoice, [B, ids.contactA, null]);
      expect(clientErrorFromDbCode(byTrigger, 'POST')).toEqual({ status: 400, message: 'Invalid reference: contact_id' });
      if (!compositeFks) return; // db:sync build has no 0169 FKs (see the header)
      const byCompositeFk = await refusal(c, insertDeal, [B, ids.stageB, ids.contactA, null]);
      expect(clientErrorFromDbCode(byCompositeFk, 'POST')).toEqual({ status: 400, message: 'Invalid reference: contact_id' });
    });
  });
});
