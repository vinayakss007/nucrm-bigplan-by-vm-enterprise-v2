-- #4379 — Provision the backup role `nucrm_backup` (the BACKUP_DATABASE_URL role).
--
-- WHY: pg_dump runs `SET row_security = off`, which PostgreSQL only honours
-- for superuser/BYPASSRLS roles, while every tenant table is FORCE ROW LEVEL
-- SECURITY — so the application role can never produce a complete dump (it
-- aborts on the first FORCE-RLS table, or worse, would dump zero tenant rows
-- if it did not). The dump therefore runs as this dedicated role
-- (PP-014/PP-015, #3255). Until now nothing in the repo created it: the
-- sibling nucrm_ops role (#3280) is close but wrong for dumps — it has no
-- USAGE on the drizzle schema (pg_dump fails locking
-- drizzle.__drizzle_migrations: "permission denied for schema drizzle",
-- proven by scratch drill), no CREATEDB (the restore-verification drill
-- creates a scratch database as this role), and read-only sessions
-- (pg_restore into the scratch database must write). This script is the
-- dump-shaped counterpart; the two roles are deliberately separate.
--
-- Least privilege for a dump role:
--   BYPASSRLS    -> row_security=off is honoured under FORCE RLS
--   NOSUPERUSER  -> cannot escalate, reset passwords, or read other DBs
--   CREATEDB     -> the verify drill creates/drops its scratch database
--   NOCREATEROLE / NOINHERIT -> privileges are exactly the grants below
--   SELECT-only on every existing table + sequence in public AND drizzle
--   INSERT/UPDATE/DELETE revoked everywhere — including backup_records:
--     record rows are written by the application role (lib/backups/
--     backup-service.ts), never by the dump role.
--
-- This script is IDEMPOTENT and NON-SCHEMA: it provisions a *role and its
-- privileges*, not tables/columns, so (per repo convention) it lives in
-- scripts/ rather than in the drizzle migration journal — exactly like
-- scripts/provision-app-role.sql (#2253) and provision-ops-role.sql (#3280).
-- Applying it is the OPERATOR's step: nothing in a pull request runs this
-- against a live database.
--
-- USAGE (the password is NEVER stored in this file — supply it from a secret manager):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--        -v backup_password="$NUCRM_BACKUP_PASSWORD" \
--        -v owner_role=postgres \
--        -f scripts/provision-backup-role.sql
--
-- Or via the wrapper that also verifies the result:
--   NUCRM_BACKUP_PASSWORD=... node scripts/provision-backup-role.mjs

\set ON_ERROR_STOP on

\if :{?owner_role}
\else
  \set owner_role postgres
\endif

-- 1. Create the backup role if missing, and (re)assert its attributes every
--    run. Attributes are stated in full because a role's flags are sticky.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nucrm_backup') THEN
    EXECUTE 'CREATE ROLE nucrm_backup LOGIN NOSUPERUSER BYPASSRLS CREATEDB NOCREATEROLE NOINHERIT';
  ELSE
    EXECUTE 'ALTER ROLE nucrm_backup LOGIN NOSUPERUSER BYPASSRLS CREATEDB NOCREATEROLE NOINHERIT';
  END IF;
END $$;

-- 2. Password from the psql variable (quoted literal; never echoed back).
ALTER ROLE nucrm_backup PASSWORD :'backup_password';

-- 3. Schema access WITHOUT the ability to create objects. Both schemas:
--    pg_dump locks drizzle.__drizzle_migrations first and fails without
--    USAGE on drizzle ("permission denied for schema drizzle" — the exact
--    failure the scratch drill hit with an ungranted BYPASSRLS role).
GRANT USAGE ON SCHEMA public, drizzle TO nucrm_backup;
REVOKE CREATE ON SCHEMA public, drizzle FROM nucrm_backup;

-- 4. SELECT on every existing table and sequence — and nothing else.
--    Sequences: pg_dump reads sequence values (last_value) for a complete
--    dump. Writes stay revoked: records are written by the app role.
GRANT SELECT ON ALL TABLES IN SCHEMA public, drizzle TO nucrm_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public, drizzle TO nucrm_backup;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public, drizzle FROM nucrm_backup;

-- 5. Extend the SELECT grants to objects the migration owner creates in the
--    future, in both schemas, so a new migration does not leave the backup
--    role unable to dump a new table (the #3280 default-privileges pattern).
SET nucrm.owner_role = :'owner_role';
DO $$
DECLARE
  v_owner text := current_setting('nucrm.owner_role', true);
BEGIN
  IF v_owner IS NULL OR v_owner = '' THEN
    RAISE EXCEPTION 'owner_role is required (pass -v owner_role=postgres)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_owner) THEN
    RAISE EXCEPTION 'owner_role "%" does not exist in pg_roles', v_owner;
  END IF;
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON TABLES TO nucrm_backup',
    v_owner);
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON SEQUENCES TO nucrm_backup',
    v_owner);
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA drizzle GRANT SELECT ON TABLES TO nucrm_backup',
    v_owner);
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA drizzle GRANT SELECT ON SEQUENCES TO nucrm_backup',
    v_owner);
END $$;

-- 6. Guards: the same three ownership/membership invariants as nucrm_ops,
--    plus this role's own CREATEDB assertion (the drill depends on it).
DO $$
DECLARE
  v_attrs record;
  v_owned integer;
  v_membership integer;
BEGIN
  SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole INTO v_attrs
    FROM pg_roles WHERE rolname = 'nucrm_backup';
  IF v_attrs.rolsuper THEN
    RAISE EXCEPTION 'nucrm_backup is a superuser — BYPASSRLS is enough; drop the superuser attribute (#4379)';
  END IF;
  IF NOT v_attrs.rolcreatedb THEN
    RAISE EXCEPTION 'nucrm_backup cannot create databases — the restore-verification drill needs a scratch database (#4379)';
  END IF;
  IF v_attrs.rolcreaterole THEN
    RAISE EXCEPTION 'nucrm_backup can create roles — it must not mint credentials (#4379)';
  END IF;

  SELECT count(*) INTO v_owned FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.oid = c.relowner
   WHERE n.nspname IN ('public', 'drizzle') AND c.relkind = 'r' AND r.rolname = 'nucrm_backup';
  IF v_owned > 0 THEN
    RAISE EXCEPTION 'nucrm_backup owns % table(s); ownership must stay with the migration owner', v_owned;
  END IF;

  SELECT count(*) INTO v_membership
    FROM pg_auth_members m
    JOIN pg_roles member ON member.oid = m.member
    JOIN pg_roles granted ON granted.oid = m.roleid
   WHERE (member.rolname = 'nucrm_backup' AND granted.rolname = 'nucrm_app')
      OR (member.rolname = 'nucrm_app' AND granted.rolname = 'nucrm_backup');
  IF v_membership > 0 THEN
    RAISE EXCEPTION 'nucrm_backup and nucrm_app are members of each other — BYPASSRLS is inherited, and the app role must stay RLS-bound (#2253)';
  END IF;

  SELECT rolsuper, rolbypassrls INTO v_attrs
    FROM pg_roles WHERE rolname = 'nucrm_app';
  IF v_attrs.rolsuper OR v_attrs.rolbypassrls THEN
    RAISE EXCEPTION 'nucrm_app is superuser or BYPASSRLS — RLS would be bypassed for the application (#2253)';
  END IF;
END $$;

DO $$
BEGIN
  RAISE NOTICE '#4379 provisioned nucrm_backup: LOGIN/NOSUPERUSER/BYPASSRLS/CREATEDB, USAGE+SELECT on public and drizzle (tables+sequences), SELECT-only';
END $$;
