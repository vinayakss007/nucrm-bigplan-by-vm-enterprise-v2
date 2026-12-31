/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0170: clear cross-workspace links left from before 0169, then VALIDATE the
-- 0169 tenant-scoped link FKs (#5476).
--
-- 0169 added (tenant_id, <link>) -> <target>(tenant_id, id) NOT VALID, so new and
-- changed links are checked but older rows were not scanned. On production the
-- only such rows were test probes from 2026-12-31 (18 links, all in one QA
-- workspace). Another install may have real ones from before the fix.
--
-- A cross-workspace link is never meaningful: RLS already hides the target
-- from the row's own workspace, so the UI showed it as "no contact/deal". The
-- link column is set to NULL. The row itself is kept (activities included, which
-- would CASCADE on delete), so no workspace loses data it could see. A link
-- whose target no longer exists at all is already impossible (bare-id FKs).
--
-- The sweep runs as super admin (the tenant_isolation policy admits every row)
-- and names the tenant test explicitly, so it never depends on session tenant.
--
-- VALIDATE takes SHARE UPDATE EXCLUSIVE on each child table (reads and writes
-- continue; only DDL waits) and scans it once. Idempotent: the sweep matches
-- nothing on a second run, and validating a valid FK is a no-op.

DO $$
BEGIN
  PERFORM set_config('app.is_super_admin', 'true', true);
  UPDATE "deals" x SET "contact_id" = NULL
   WHERE x."contact_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "contacts" g WHERE g."id" = x."contact_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "deals" x SET "company_id" = NULL
   WHERE x."company_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "companies" g WHERE g."id" = x."company_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "leads" x SET "contact_id" = NULL
   WHERE x."contact_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "contacts" g WHERE g."id" = x."contact_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "leads" x SET "company_id" = NULL
   WHERE x."company_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "companies" g WHERE g."id" = x."company_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "contacts" x SET "company_id" = NULL
   WHERE x."company_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "companies" g WHERE g."id" = x."company_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "tasks" x SET "contact_id" = NULL
   WHERE x."contact_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "contacts" g WHERE g."id" = x."contact_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "tasks" x SET "deal_id" = NULL
   WHERE x."deal_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "deals" g WHERE g."id" = x."deal_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "tasks" x SET "company_id" = NULL
   WHERE x."company_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "companies" g WHERE g."id" = x."company_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "activities" x SET "contact_id" = NULL
   WHERE x."contact_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "contacts" g WHERE g."id" = x."contact_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "activities" x SET "deal_id" = NULL
   WHERE x."deal_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "deals" g WHERE g."id" = x."deal_id" AND g."tenant_id" = x."tenant_id");
  UPDATE "activities" x SET "company_id" = NULL
   WHERE x."company_id" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "companies" g WHERE g."id" = x."company_id" AND g."tenant_id" = x."tenant_id");
END $$;

ALTER TABLE "deals" VALIDATE CONSTRAINT "deals_tenant_contact_id_fk";
ALTER TABLE "deals" VALIDATE CONSTRAINT "deals_tenant_company_id_fk";
ALTER TABLE "leads" VALIDATE CONSTRAINT "leads_tenant_contact_id_fk";
ALTER TABLE "leads" VALIDATE CONSTRAINT "leads_tenant_company_id_fk";
ALTER TABLE "contacts" VALIDATE CONSTRAINT "contacts_tenant_company_id_fk";
ALTER TABLE "tasks" VALIDATE CONSTRAINT "tasks_tenant_contact_id_fk";
ALTER TABLE "tasks" VALIDATE CONSTRAINT "tasks_tenant_deal_id_fk";
ALTER TABLE "tasks" VALIDATE CONSTRAINT "tasks_tenant_company_id_fk";
ALTER TABLE "activities" VALIDATE CONSTRAINT "activities_tenant_contact_id_fk";
ALTER TABLE "activities" VALIDATE CONSTRAINT "activities_tenant_deal_id_fk";
ALTER TABLE "activities" VALIDATE CONSTRAINT "activities_tenant_company_id_fk";
