-- 0161: workflow links between sales and delivery records (runtime audit 2026-12-29, gaps G3/G4/G6).
--
-- A won deal could not be handed to delivery: `projects` had no link to the
-- customer or the deal, `contracts` none to the deal or quote it formalises, and
-- `service_subscriptions` none to the deal that sold them. All columns are
-- nullable with ON DELETE SET NULL, like the existing contact/company links, so
-- every existing row and insert stays valid. Tenant scoping is unchanged: the
-- tables keep their tenant_id RLS policies, and the API checks that a linked
-- record belongs to the same tenant before writing it.
--
-- Indexes are built online (CONCURRENTLY) outside a transaction; scripts/migrate.ts
-- routes a pending set carrying CONCURRENTLY DDL through applyMigrationFile (#3301).
-- A failed concurrent build leaves an INVALID shell that `IF NOT EXISTS` would then
-- skip, so sweep `pg_index.indisvalid = false` before re-running if a build fails.
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "contact_id" uuid;
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "company_id" uuid;
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "deal_id" uuid;
ALTER TABLE "contracts" ADD COLUMN IF NOT EXISTS "deal_id" uuid;
ALTER TABLE "contracts" ADD COLUMN IF NOT EXISTS "quote_id" uuid;
ALTER TABLE "service_subscriptions" ADD COLUMN IF NOT EXISTS "deal_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "fk_projects_contact" FOREIGN KEY ("contact_id") REFERENCES "contacts"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "fk_projects_company" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "fk_projects_deal" FOREIGN KEY ("deal_id") REFERENCES "deals"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "contracts" ADD CONSTRAINT "fk_contracts_deal" FOREIGN KEY ("deal_id") REFERENCES "deals"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "contracts" ADD CONSTRAINT "fk_contracts_quote" FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "service_subscriptions" ADD CONSTRAINT "fk_service_subscriptions_deal" FOREIGN KEY ("deal_id") REFERENCES "deals"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_projects_contact" ON "projects" ("contact_id");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_projects_company" ON "projects" ("company_id");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_projects_deal" ON "projects" ("deal_id");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_contracts_deal" ON "contracts" ("deal_id");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_contracts_quote" ON "contracts" ("quote_id");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_service_subscriptions_deal" ON "service_subscriptions" ("deal_id");
