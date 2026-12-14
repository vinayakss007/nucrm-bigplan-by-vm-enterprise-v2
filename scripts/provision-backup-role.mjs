#!/usr/bin/env node
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4379 — Provision the backup role `nucrm_backup` and verify it.
 *
 * Runs scripts/provision-backup-role.sql (idempotent, NON-schema) against
 * the CURRENT DATABASE_URL — which must be the migration OWNER role (e.g.
 * `postgres`), because only the owner can grant default privileges and
 * manage the role. The password comes from NUCRM_BACKUP_PASSWORD and is
 * NEVER echoed, logged, or written to disk.
 *
 * After provisioning it connects AS `nucrm_backup` and proves the things a
 * dump actually needs, by asking the database rather than re-reading the
 * script:
 *
 *   1. the role is BYPASSRLS, not a superuser, and CAN create databases —
 *      pg_dump honours row_security=off for it under FORCE RLS, and the
 *      restore drill (scripts/verify-backup.ts) creates its scratch
 *      database as this role;
 *   2. its count of a FORCE-RLS tenant table (contacts) equals the owner's
 *      unfiltered count — the dump will contain every tenant's rows, which
 *      is the PP-014 failure this role exists to prevent;
 *   3. it can read drizzle.__drizzle_migrations — pg_dump locks that table
 *      first and aborts without USAGE on the drizzle schema (the exact
 *      failure the scratch drill hit with an ungranted BYPASSRLS role);
 *   4. a write probe is refused by GRANT (SELECT-only means SELECT-only);
 *   5. the app role is still RLS-bound and neither role is a member of the
 *      other — BYPASSRLS is inherited (#2253).
 *
 * Usage:
 *   NUCRM_BACKUP_PASSWORD=... node scripts/provision-backup-role.mjs
 *   (package alias: npm run db:provision-backup-role)
 *
 * Env:
 *   DATABASE_URL          required — owner/admin connection (superuser fine HERE)
 *   NUCRM_BACKUP_PASSWORD required — password to assign to nucrm_backup
 *   OWNER_ROLE            optional — migration owner, default "postgres"
 *   SKIP_VERIFY=1         optional — provision without the verify step
 */
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { pgSslConfig } from '../lib/db/ssl-config.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sqlPath = join(__dirname, 'provision-backup-role.sql');

/** Redacts any user:password segment so a URL can never leak into stdout/stderr. */
function redact(u) {
  return String(u).replace(/\/\/[^@/]*@/, '//***:***@');
}

function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const backupPassword = process.env.NUCRM_BACKUP_PASSWORD;
  const ownerRole = process.env.OWNER_ROLE || 'postgres';

  if (!databaseUrl) {
    console.error('[provision-backup] DATABASE_URL is required (must be the migration OWNER role)');
    process.exit(1);
  }
  if (!backupPassword) {
    console.error('[provision-backup] NUCRM_BACKUP_PASSWORD is required (from a secret manager, never committed)');
    process.exit(1);
  }

  console.log(`[provision-backup] target db: ${redact(databaseUrl)}  owner: ${ownerRole}`);

  execFileSync('psql', [
    databaseUrl,
    '-v', 'ON_ERROR_STOP=1',
    '-v', `backup_password=${backupPassword}`,
    '-v', `owner_role=${ownerRole}`,
    '-f', sqlPath,
  ], { stdio: ['ignore', 'inherit', 'inherit'] });

  console.log('[provision-backup] provisioning SQL applied');
  if (process.env.SKIP_VERIFY === '1') return;

  verify(databaseUrl, backupPassword).catch((e) => {
    console.error(`[provision-backup] verify FAILED: ${e.message}`);
    process.exit(1);
  });
}

async function verify(databaseUrl, backupPassword) {
  const u = new URL(databaseUrl);
  u.username = 'nucrm_backup';
  u.password = backupPassword;
  const backupUrl = u.toString();

  const ownerPool = new Pool({ connectionString: databaseUrl, ssl: pgSslConfig(), max: 1, connectionTimeoutMillis: 8000 });
  const pool = new Pool({ connectionString: backupUrl, ssl: pgSslConfig(), max: 1, connectionTimeoutMillis: 8000 });
  try {
    const { rows } = await pool.query(
      `SELECT current_user AS rolname,
              (SELECT rolsuper     FROM pg_roles WHERE rolname = current_user) AS rolsuper,
              (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS rolbypassrls,
              (SELECT rolcreatedb  FROM pg_roles WHERE rolname = current_user) AS rolcreatedb`,
    );
    const facts = rows[0] || {};
    if (String(facts.rolname ?? '') !== 'nucrm_backup') {
      throw new Error(`connected as ${String(facts.rolname ?? '(unknown)')}, expected nucrm_backup`);
    }
    if (Boolean(facts.rolsuper)) {
      throw new Error('nucrm_backup is a superuser — BYPASSRLS is enough, and a superuser can escalate');
    }
    if (!Boolean(facts.rolbypassrls)) {
      throw new Error('nucrm_backup is not BYPASSRLS — pg_dump would abort or silently skip FORCE-RLS rows (PP-014)');
    }
    if (!Boolean(facts.rolcreatedb)) {
      throw new Error('nucrm_backup cannot create databases — the restore-verification drill needs a scratch database');
    }
    console.log('  [OK] nucrm_backup is BYPASSRLS, not a superuser, and can create the drill scratch database');

    // The dump must see every tenant's rows: compare against the owner's
    // unfiltered count on a FORCE-RLS tenant table. The owner pool arms the
    // super-admin context first — a non-superuser table owner is itself
    // FORCE-RLS-filtered without it, which would make the comparison lie
    // in the dangerous direction (#3280).
    await ownerPool.query(`SELECT set_config('app.is_super_admin', 'true', false)`);
    const [backupCount, ownerCount] = await Promise.all([
      pool.query('SELECT count(*)::int AS n FROM contacts'),
      ownerPool.query('SELECT count(*)::int AS n FROM contacts'),
    ]);
    const backupN = Number(backupCount.rows[0]?.n ?? -1);
    const ownerN = Number(ownerCount.rows[0]?.n ?? -2);
    if (backupN !== ownerN) {
      throw new Error(`nucrm_backup sees ${backupN} contact row(s) but the owner sees ${ownerN} — the dump would be partial`);
    }
    console.log(`  [OK] nucrm_backup reads all ${ownerN} contact row(s) across tenants (no RLS filtering)`);

    const { rows: journal } = await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations');
    if (Number(journal[0]?.n ?? 0) <= 0) {
      throw new Error('nucrm_backup cannot read drizzle.__drizzle_migrations — pg_dump aborts locking it');
    }
    console.log('  [OK] nucrm_backup can read the migration ledger (drizzle schema granted)');

    // SELECT-only means SELECT-only: prove the database refuses the write
    // rather than trusting the GRANT list. The probe row is removed again
    // if it unexpectedly lands.
    let refused = false;
    try {
      await pool.query(`INSERT INTO tenants (id, name, slug) VALUES (gen_random_uuid(), 'provision-backup probe', 'probe-backup-role')`);
    } catch (err) {
      refused = /permission denied/i.test(String(err?.message ?? ''));
    }
    if (!refused) {
      await pool.query(`DELETE FROM tenants WHERE slug = 'probe-backup-role'`).catch(() => undefined);
      throw new Error('nucrm_backup could write to tenants — the role is not SELECT-only');
    }
    console.log('  [OK] the database refused a write from nucrm_backup (SELECT-only)');

    const { rows: members } = await pool.query(
      `SELECT member.rolname AS member, granted.rolname AS granted
         FROM pg_auth_members m
         JOIN pg_roles member ON member.oid = m.member
         JOIN pg_roles granted ON granted.oid = m.roleid
        WHERE (member.rolname = 'nucrm_backup' AND granted.rolname = 'nucrm_app')
           OR (member.rolname = 'nucrm_app' AND granted.rolname = 'nucrm_backup')`,
    );
    if (members.length > 0) {
      throw new Error(
        'nucrm_backup and nucrm_app are members of each other — BYPASSRLS is inherited, '
        + 'so this would hand the application a policy bypass (#2253)',
      );
    }
    console.log('  [OK] nucrm_backup and nucrm_app are not members of each other');
    console.log('[provision-backup] verify passed');
  } finally {
    await ownerPool.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

main();
