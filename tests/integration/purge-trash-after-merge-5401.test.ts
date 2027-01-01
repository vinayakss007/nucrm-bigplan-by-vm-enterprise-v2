/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5401 acceptance: purge_trash() against a real Postgres, after a contact merge.
 *
 * The bug: contact_merge_history.{primary,merged}_contact_id and
 * ai_email_drafts.deal_id referenced their rows with NO ACTION. A merge
 * soft-deletes the duplicate contact, so 30 days later purge_trash()'s
 * `DELETE FROM contacts ...` hit the merge record and aborted, and that
 * workspace's trash was never purged again:
 *
 *   ERROR: update or delete on table "contacts" violates foreign key constraint
 *   "contact_merge_history_merged_contact_id_contacts_id_fk"
 *
 * The fix (migration 0166) makes all three ON DELETE SET NULL. This test
 * proves the observable outcome: the purge completes, the trashed contact and
 * deal are gone, and the merge record and the AI draft survive with their
 * pointer cleared.
 *
 * The delete is the one purge_trash() runs (`DELETE FROM contacts/deals WHERE
 * deleted_at < now - 30 days`), issued directly so the foreign keys are
 * exercised on any build: CI's integration database comes from `db:sync`
 * (the drizzle schema) and has no purge_trash() function. Where the function
 * exists (a migration-built database), one more case calls it end to end.
 *
 * Everything runs in one transaction that is rolled back, so the test leaves
 * no rows behind and nothing real is deleted.
 * Self-skips when no database is reachable, like the other integration suites.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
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

const TENANT = randomUUID();
const PRIMARY = randomUUID();
const DUPLICATE = randomUUID();
const HISTORY = randomUUID();
const PIPELINE = randomUUID();
const STAGE = randomUUID();
const DEAL = randomUUID();
const DRAFT = randomUUID();

d('#5401 purge_trash() after a contact merge', () => {
  let pool: Pool;
  let client: PoolClient;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Purge 5401', $2)`, [TENANT, `purge-5401-${TENANT.slice(0, 8)}`]);
    await client.query(
      `INSERT INTO contacts (id, tenant_id, first_name) VALUES ($1, $3, 'Primary'), ($2, $3, 'Duplicate')`,
      [PRIMARY, DUPLICATE, TENANT],
    );
    // What POST /api/tenant/contacts/merge writes: the merge record, then the duplicate soft-deleted.
    await client.query(
      `INSERT INTO contact_merge_history (id, tenant_id, primary_contact_id, merged_contact_id, merged_fields)
       VALUES ($1, $2, $3, $4, '{"email":"dup@example.test"}')`,
      [HISTORY, TENANT, PRIMARY, DUPLICATE],
    );
    await client.query(`UPDATE contacts SET deleted_at = NOW() - interval '31 days' WHERE id = $1`, [DUPLICATE]);
    // A trashed deal with an AI draft against it: the third NO ACTION key.
    await client.query(`INSERT INTO pipelines (id, tenant_id, name) VALUES ($1, $2, 'P')`, [PIPELINE, TENANT]);
    await client.query(`INSERT INTO deal_stages (id, tenant_id, pipeline_id, name) VALUES ($1, $2, $3, 'S')`, [STAGE, TENANT, PIPELINE]);
    await client.query(
      `INSERT INTO deals (id, tenant_id, stage_id, title, deleted_at) VALUES ($1, $2, $3, 'Old deal', NOW() - interval '31 days')`,
      [DEAL, TENANT, STAGE],
    );
    await client.query(
      `INSERT INTO ai_email_drafts (id, tenant_id, deal_id, purpose, subject, body) VALUES ($1, $2, $3, 'follow_up', 's', 'b')`,
      [DRAFT, TENANT, DEAL],
    );
  });

  afterAll(async () => {
    await client?.query('ROLLBACK').catch(() => {});
    client?.release();
    await pool?.end();
  });

  it('hard-deleting the trashed rows succeeds instead of failing on the merge record', async () => {
    await client.query('SAVEPOINT purge');
    await expect(client.query(
      `DELETE FROM contacts WHERE id = $1 AND deleted_at < NOW() - interval '30 days'`, [DUPLICATE],
    )).resolves.toMatchObject({ rowCount: 1 });
    await expect(client.query(
      `DELETE FROM deals WHERE id = $1 AND deleted_at < NOW() - interval '30 days'`, [DEAL],
    )).resolves.toMatchObject({ rowCount: 1 });
    await client.query('RELEASE SAVEPOINT purge');
  });

  it('hard-deletes the trashed contact and deal', async () => {
    const contacts = await client.query('SELECT 1 FROM contacts WHERE id = $1', [DUPLICATE]);
    const deals = await client.query('SELECT 1 FROM deals WHERE id = $1', [DEAL]);
    expect(contacts.rowCount).toBe(0);
    expect(deals.rowCount).toBe(0);
  });

  it('keeps the merge record, pointing at the surviving contact only', async () => {
    const { rows } = await client.query(
      'SELECT primary_contact_id, merged_contact_id, merged_fields FROM contact_merge_history WHERE id = $1',
      [HISTORY],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].primary_contact_id).toBe(PRIMARY);
    expect(rows[0].merged_contact_id).toBeNull();
    expect(rows[0].merged_fields).toEqual({ email: 'dup@example.test' });
  });

  it('keeps the AI draft with its deal cleared', async () => {
    const { rows } = await client.query('SELECT deal_id FROM ai_email_drafts WHERE id = $1', [DRAFT]);
    expect(rows).toHaveLength(1);
    expect(rows[0].deal_id).toBeNull();
  });
});

const hasPurgeFunction = dbAvailable && await (async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000 });
  try {
    const { rows } = await pool.query(`SELECT to_regprocedure('public.purge_trash()') IS NOT NULL AS present`);
    return rows[0]?.present === true;
  } finally {
    await pool.end().catch(() => {});
  }
})();

// purge_trash() comes from migration 0032; a db:sync-built database does not have it.
(hasPurgeFunction ? describe : describe.skip)('#5401 purge_trash() end to end (migration-built databases)', () => {
  it('completes after a merge and leaves the merge record behind', async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const c = await pool.connect();
    const tenant = randomUUID();
    const [primary, duplicate, history] = [randomUUID(), randomUUID(), randomUUID()];
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Purge 5401 e2e', $2)`, [tenant, `purge-5401-e2e-${tenant.slice(0, 8)}`]);
      await c.query(`INSERT INTO contacts (id, tenant_id, first_name) VALUES ($1, $3, 'Primary'), ($2, $3, 'Duplicate')`, [primary, duplicate, tenant]);
      await c.query(
        `INSERT INTO contact_merge_history (id, tenant_id, primary_contact_id, merged_contact_id) VALUES ($1, $2, $3, $4)`,
        [history, tenant, primary, duplicate],
      );
      await c.query(`UPDATE contacts SET deleted_at = NOW() - interval '31 days' WHERE id = $1`, [duplicate]);
      await c.query('SELECT public.purge_trash()');
      expect((await c.query('SELECT 1 FROM contacts WHERE id = $1', [duplicate])).rowCount).toBe(0);
      const { rows } = await c.query('SELECT merged_contact_id FROM contact_merge_history WHERE id = $1', [history]);
      expect(rows).toEqual([{ merged_contact_id: null }]);
    } finally {
      await c.query('ROLLBACK').catch(() => {});
      c.release();
      await pool.end();
    }
  });
});
