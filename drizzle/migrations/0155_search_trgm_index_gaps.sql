/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0155: finish the pg_trgm coverage 0079 started (#4774).
--
-- 0079 indexed contacts(first_name,last_name,email,phone), leads(the same four),
-- companies(name) and deals(title). The global search still filters on columns
-- outside that set, so those predicates stayed sequential scans:
--   leads     : company_name
--   companies : industry, website, phone
--   tasks     : title, description
--   contacts  : (first_name || ' ' || last_name)  -- also used by the deals and
--               tasks branches through the contacts join
--   leads     : (first_name || ' ' || last_name)
-- The concatenated expression cannot use the per-column indexes, so it gets its
-- own expression index.
--
-- Online builds (CONCURRENTLY) outside a transaction; scripts/migrate.ts routes
-- these through applyMigrationFile (#3301). A failed concurrent build leaves an
-- INVALID shell; re-running is safe because IF NOT EXISTS skips it - sweep
-- pg_index.indisvalid = false manually if a build fails.
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_leads_company_name_trgm ON leads USING gin (company_name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_companies_industry_trgm ON companies USING gin (industry gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_companies_website_trgm ON companies USING gin (website gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_companies_phone_trgm ON companies USING gin (phone gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tasks_title_trgm ON tasks USING gin (title gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tasks_description_trgm ON tasks USING gin (description gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_contacts_full_name_trgm ON contacts USING gin ((first_name || ' ' || last_name) gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_leads_full_name_trgm ON leads USING gin ((first_name || ' ' || last_name) gin_trgm_ops);
