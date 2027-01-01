/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder4 #5: `inboxThreadScope` against a real Postgres.
 *
 * One mailbox connected by OWNER holds three threads: one linked to a contact
 * assigned to REP, one linked to OWNER's contact, one with no contact. A rep
 * sees only their contact's thread, `contacts.view_all` sees both linked
 * threads, the mailbox owner sees all three, an admin sees all three.
 *
 * Self-skips when no database is reachable, like the other integration suites.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq, isNull } from 'drizzle-orm';
import { contacts, emailThreads } from '@/drizzle/schema';
import type { AuthContext } from '@/lib/auth/middleware';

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
const OWNER = randomUUID();
const REP = randomUUID();
const VIEW_ALL = randomUUID();
const MAILBOX = randomUUID();
const REP_CONTACT = randomUUID();
const OWNER_CONTACT = randomUUID();

function ctx(userId: string, perms: Record<string, boolean>, isAdmin = false): AuthContext {
  return {
    userId, tenantId: TENANT, isAdmin, isSuperAdmin: false, roleSlug: isAdmin ? 'admin' : 'sales_rep', permissions: perms,
  } as unknown as AuthContext;
}

d('inbox thread scope on Postgres (finder4 #5)', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query(
      `INSERT INTO users (id, email) VALUES ($1,$4),($2,$5),($3,$6)`,
      [OWNER, REP, VIEW_ALL, `owner-${RUN}@probe.test`, `rep-${RUN}@probe.test`, `va-${RUN}@probe.test`],
    );
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'Inbox Scope',$2)`, [TENANT, `inbox-scope-${RUN}`]);
    // 'google' rather than 'gmail': the scope ignores the type, and 'google' is
    // accepted by chk_integrations_type on every schema the suite runs against.
    await pool.query(
      `INSERT INTO integrations (id, tenant_id, user_id, type, name, config, is_active)
       VALUES ($1,$2,$3,'google','Mailbox',jsonb_build_object('connectedBy',$4::text),true)`,
      [MAILBOX, TENANT, OWNER, OWNER],
    );
    await pool.query(
      `INSERT INTO contacts (id, tenant_id, first_name, assigned_to) VALUES ($1,$3,'Rep',$4),($2,$3,'Owner',$5)`,
      [REP_CONTACT, OWNER_CONTACT, TENANT, REP, OWNER],
    );
    await pool.query(
      `INSERT INTO email_threads (tenant_id, mailbox_id, provider_thread_id, subject, contact_id)
       VALUES ($1,$2,'a','rep-contact',$3),($1,$2,'b','owner-contact',$4),($1,$2,'u','unlinked',NULL)`,
      [TENANT, MAILBOX, REP_CONTACT, OWNER_CONTACT],
    );
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM email_threads WHERE tenant_id = $1`, [TENANT]);
    await pool.query(`DELETE FROM contacts WHERE tenant_id = $1`, [TENANT]);
    await pool.query(`DELETE FROM integrations WHERE tenant_id = $1`, [TENANT]);
    await pool.query(`DELETE FROM tenants WHERE id = $1`, [TENANT]);
    await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[OWNER, REP, VIEW_ALL]]);
    await pool.end();
  });

  async function visible(who: AuthContext): Promise<string[]> {
    const { inboxThreadScope } = await import('@/lib/email-sync/access');
    const db = drizzle(pool);
    const rows = await db
      .select({ subject: emailThreads.subject })
      .from(emailThreads)
      // Same join as GET /api/tenant/inbox: the scope's contacts subquery must
      // not bind to the outer joined `contacts`.
      .leftJoin(contacts, eq(contacts.id, emailThreads.contactId))
      .where(and(eq(emailThreads.tenantId, TENANT), isNull(emailThreads.deletedAt), await inboxThreadScope(who)));
    return rows.map((r) => r.subject ?? '').sort();
  }

  it("a rep sees only their own contact's thread", async () => {
    expect(await visible(ctx(REP, { 'contacts.view': true }))).toEqual(['rep-contact']);
  });

  it('contacts.view_all sees every linked thread, not unlinked mail', async () => {
    expect(await visible(ctx(VIEW_ALL, { 'contacts.view': true, 'contacts.view_all': true })))
      .toEqual(['owner-contact', 'rep-contact']);
  });

  it('the member who connected the mailbox sees all of it', async () => {
    expect(await visible(ctx(OWNER, { 'contacts.view': true }))).toEqual(['owner-contact', 'rep-contact', 'unlinked']);
  });

  it('an admin sees all of it', async () => {
    expect(await visible(ctx(VIEW_ALL, {}, true))).toEqual(['owner-contact', 'rep-contact', 'unlinked']);
  });
});
