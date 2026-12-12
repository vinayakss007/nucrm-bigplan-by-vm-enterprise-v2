/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 *
 * #4379 — the backup role `nucrm_backup` (the BACKUP_DATABASE_URL role).
 *
 * pg_dump runs `SET row_security = off`, honoured only for superuser/
 * BYPASSRLS roles, while every tenant table is FORCE ROW LEVEL SECURITY —
 * so the dump role must bypass RLS. Before this script nothing in the repo
 * provisioned that role: the sibling nucrm_ops role (#3280) lacks USAGE on
 * the drizzle schema (pg_dump aborts: "permission denied for schema
 * drizzle" — proven by scratch drill) and CREATEDB (the restore drill
 * creates its scratch database as the backup role).
 *
 * Ratchets over the provisioning SQL, because role flags are sticky and a
 * missing grant is invisible until 2am:
 *   - BYPASSRLS, never superuser, CREATEDB, no CREATEROLE;
 *   - SELECT-only on public AND drizzle (tables + sequences), writes revoked
 *     — backup_records rows stay the application role's job;
 *   - never a member of / granting to the app role (BYPASSRLS is inherited);
 *   - wrapper verifies by asking the database (flags, unfiltered count,
 *     ledger readability, refused write probe).
 *
 * Mirrors tests/unit/ops-role-3280.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname!, '../..');
const sql = readFileSync(join(ROOT, 'scripts/provision-backup-role.sql'), 'utf8');
const wrapper = readFileSync(join(ROOT, 'scripts/provision-backup-role.mjs'), 'utf8');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};
const doc = readFileSync(join(ROOT, 'docs/database-security.md'), 'utf8');
const envExample = readFileSync(join(ROOT, '.env.example'), 'utf8');

const roleStatements = sql
  .split('\n')
  .filter((l) => /(GRANT|REVOKE|CREATE ROLE|ALTER ROLE)/i.test(l))
  .filter((l) => /nucrm_backup/i.test(l));

const code = sql
  .split('\n')
  .map((l) => l.replace(/--.*$/, ''))
  .join('\n');

describe('provision-backup-role.sql (#4379)', () => {
  it('creates the nucrm_backup role idempotently with its full attribute set re-asserted', () => {
    expect(sql).toMatch(/CREATE ROLE nucrm_backup/i);
    expect(sql).toMatch(/ALTER ROLE nucrm_backup/i);
    expect(sql).toMatch(/IF NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'nucrm_backup'\)/);
    expect(sql).toMatch(/LOGIN NOSUPERUSER BYPASSRLS CREATEDB NOCREATEROLE NOINHERIT/i);
  });

  it('is BYPASSRLS (the dump point) and can create the drill scratch database', () => {
    expect(sql).toMatch(/BYPASSRLS/i);
    expect(sql).toMatch(/rolbypassrls/i);
    expect(sql).toMatch(/rolcreatedb/i);
    expect(sql).toMatch(/cannot create databases/i);
  });

  it('is never a superuser and never a role-maker', () => {
    for (const line of roleStatements) {
      expect(line).not.toMatch(/(?<!NO)SUPERUSER/i);
      expect(line).not.toMatch(/(?<!NO)CREATEROLE/i);
    }
    expect(sql).toMatch(/nucrm_backup is a superuser/i);
  });

  it('grants SELECT on public AND drizzle — tables and sequences — and no writes', () => {
    expect(sql).toMatch(/GRANT USAGE ON SCHEMA public, drizzle TO nucrm_backup/i);
    expect(sql).toMatch(/GRANT SELECT ON ALL TABLES IN SCHEMA public, drizzle TO nucrm_backup/i);
    expect(sql).toMatch(/GRANT SELECT ON ALL SEQUENCES IN SCHEMA public, drizzle TO nucrm_backup/i);
    expect(code).not.toMatch(/GRANT[^;]*\b(INSERT|UPDATE|DELETE|TRUNCATE|ALL PRIVILEGES)\b[^;]*TO nucrm_backup/i);
    expect(sql).toMatch(/REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public, drizzle FROM nucrm_backup/i);
    expect(sql).toMatch(/REVOKE CREATE ON SCHEMA public, drizzle FROM nucrm_backup/i);
  });

  it('extends SELECT to future owner-created tables and sequences in both schemas', () => {
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON TABLES TO nucrm_backup/i);
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON SEQUENCES TO nucrm_backup/i);
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA drizzle GRANT SELECT ON TABLES TO nucrm_backup/i);
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA drizzle GRANT SELECT ON SEQUENCES TO nucrm_backup/i);
  });

  it('never puts the backup role and the app role in a membership with each other', () => {
    expect(code).not.toMatch(/GRANT nucrm_backup TO nucrm_app/i);
    expect(code).not.toMatch(/GRANT nucrm_app TO nucrm_backup/i);
    expect(sql).toMatch(/must stay RLS-bound/i);
  });

  it('refuses to own tables and re-asserts the app role invariant', () => {
    expect(sql).toMatch(/owns % public table|owns .* table\(s\)/i);
    expect(sql).toMatch(/nucrm_app is superuser or BYPASSRLS/i);
  });

  it('takes the password from a psql variable, never a committed literal', () => {
    expect(sql).toMatch(/ALTER ROLE nucrm_backup PASSWORD :'backup_password'/);
    expect(code).not.toMatch(/PASSWORD\s+'[^:'][^']*'/i);
    expect(sql).toMatch(/\\set ON_ERROR_STOP on/);
  });
});

describe('provision-backup-role.mjs wrapper (#4379)', () => {
  it('requires the password from the environment and never prints it', () => {
    expect(wrapper).toContain('NUCRM_BACKUP_PASSWORD is required');
    expect(wrapper).toContain('redact(databaseUrl)');
    expect(wrapper).not.toMatch(/console\.log\([^)]*backupPassword/);
  });

  it('verifies by asking the database: flags, unfiltered count, ledger read, refused write', () => {
    expect(wrapper).toContain('rolcreatedb');
    expect(wrapper).toContain('nucrm_backup sees');
    expect(wrapper).toContain('drizzle.__drizzle_migrations');
    expect(wrapper).toContain('permission denied');
    expect(wrapper).toContain('SELECT-only');
  });

  it('is wired as an npm script and documented', () => {
    expect(pkg.scripts['db:provision-backup-role']).toBe('npx tsx scripts/provision-backup-role.mjs');
    expect(doc).toContain('provision-backup-role');
    expect(envExample).toContain('db:provision-backup-role');
    expect(envExample).toMatch(/^NUCRM_BACKUP_PASSWORD=$/m);
  });
});
