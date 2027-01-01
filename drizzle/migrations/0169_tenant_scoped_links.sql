/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0169: a link can only point at a row in the same workspace (#5476).
--
-- deals, leads, contacts, tasks and activities carry link columns (contact_id,
-- company_id, deal_id) whose only FK was the bare id. Measured on production
-- 2026-12-31: an admin of workspace B created deals, leads, contacts and tasks
-- linked to workspace A's contact, company and deal ids, and every request
-- succeeded. RLS hid A's data from B, so nothing leaked, but the rows pointed
-- across tenants, and because those FKs are ON DELETE SET NULL / CASCADE, a
-- hard delete in A rewrote B's rows and deleted B's activities.
--
-- The rule is now in the schema, so it holds for every writer (routes, imports,
-- workers, future code): each link gets a composite FK
--   (tenant_id, <link>) REFERENCES <target> (tenant_id, id)
-- Referential-integrity checks bypass RLS, so the check sees the real target
-- in every session context. A violation is SQLSTATE 23503, which the API maps
-- to 400 "Invalid reference" (lib/api/db-client-error.ts).
--
-- ON DELETE keeps the existing behaviour per table, but SET NULL names the
-- link column only (PostgreSQL 15+ column list), so deleting a target clears
-- the link and never the row's tenant_id. activities keeps CASCADE.
--
-- The composite FK needs a non-partial unique key on (tenant_id, id) in each
-- target. id is already the primary key, so the index adds no new uniqueness;
-- it is declared absolute in scripts/partial-unique-absolute.json.
--
-- NOT VALID on purpose: new and changed links are checked from now on, while
-- the few existing cross-tenant rows (test probes) are left alone instead of
-- being rewritten by a migration. Clean them, then VALIDATE in a later file.
--
-- The bare id FKs stay: they still enforce existence. All indexes are
-- CONCURRENTLY (#3301). Idempotent: IF NOT EXISTS / DROP CONSTRAINT IF EXISTS.

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "contacts_tenant_id_id_key" ON "contacts" ("tenant_id", "id");
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "companies_tenant_id_id_key" ON "companies" ("tenant_id", "id");
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "deals_tenant_id_id_key" ON "deals" ("tenant_id", "id");

ALTER TABLE "deals" DROP CONSTRAINT IF EXISTS "deals_tenant_contact_id_fk";
ALTER TABLE "deals" ADD CONSTRAINT "deals_tenant_contact_id_fk"
  FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "public"."contacts"("tenant_id", "id") ON DELETE SET NULL ("contact_id") NOT VALID;
ALTER TABLE "deals" DROP CONSTRAINT IF EXISTS "deals_tenant_company_id_fk";
ALTER TABLE "deals" ADD CONSTRAINT "deals_tenant_company_id_fk"
  FOREIGN KEY ("tenant_id", "company_id") REFERENCES "public"."companies"("tenant_id", "id") ON DELETE SET NULL ("company_id") NOT VALID;
ALTER TABLE "leads" DROP CONSTRAINT IF EXISTS "leads_tenant_contact_id_fk";
ALTER TABLE "leads" ADD CONSTRAINT "leads_tenant_contact_id_fk"
  FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "public"."contacts"("tenant_id", "id") ON DELETE SET NULL ("contact_id") NOT VALID;
ALTER TABLE "leads" DROP CONSTRAINT IF EXISTS "leads_tenant_company_id_fk";
ALTER TABLE "leads" ADD CONSTRAINT "leads_tenant_company_id_fk"
  FOREIGN KEY ("tenant_id", "company_id") REFERENCES "public"."companies"("tenant_id", "id") ON DELETE SET NULL ("company_id") NOT VALID;
ALTER TABLE "contacts" DROP CONSTRAINT IF EXISTS "contacts_tenant_company_id_fk";
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_tenant_company_id_fk"
  FOREIGN KEY ("tenant_id", "company_id") REFERENCES "public"."companies"("tenant_id", "id") ON DELETE SET NULL ("company_id") NOT VALID;
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_tenant_contact_id_fk";
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_tenant_contact_id_fk"
  FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "public"."contacts"("tenant_id", "id") ON DELETE SET NULL ("contact_id") NOT VALID;
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_tenant_deal_id_fk";
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_tenant_deal_id_fk"
  FOREIGN KEY ("tenant_id", "deal_id") REFERENCES "public"."deals"("tenant_id", "id") ON DELETE SET NULL ("deal_id") NOT VALID;
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_tenant_company_id_fk";
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_tenant_company_id_fk"
  FOREIGN KEY ("tenant_id", "company_id") REFERENCES "public"."companies"("tenant_id", "id") ON DELETE SET NULL ("company_id") NOT VALID;
ALTER TABLE "activities" DROP CONSTRAINT IF EXISTS "activities_tenant_contact_id_fk";
ALTER TABLE "activities" ADD CONSTRAINT "activities_tenant_contact_id_fk"
  FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "public"."contacts"("tenant_id", "id") ON DELETE CASCADE NOT VALID;
ALTER TABLE "activities" DROP CONSTRAINT IF EXISTS "activities_tenant_deal_id_fk";
ALTER TABLE "activities" ADD CONSTRAINT "activities_tenant_deal_id_fk"
  FOREIGN KEY ("tenant_id", "deal_id") REFERENCES "public"."deals"("tenant_id", "id") ON DELETE CASCADE NOT VALID;
ALTER TABLE "activities" DROP CONSTRAINT IF EXISTS "activities_tenant_company_id_fk";
ALTER TABLE "activities" ADD CONSTRAINT "activities_tenant_company_id_fk"
  FOREIGN KEY ("tenant_id", "company_id") REFERENCES "public"."companies"("tenant_id", "id") ON DELETE CASCADE NOT VALID;
