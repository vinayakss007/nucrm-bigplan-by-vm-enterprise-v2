/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- Down for 0155: drop the 8 trigram indexes added on top of 0079's set.
-- Plain DROP INDEX is safe inside a transaction.

DROP INDEX IF EXISTS "public"."idx_leads_company_name_trgm";
DROP INDEX IF EXISTS "public"."idx_companies_industry_trgm";
DROP INDEX IF EXISTS "public"."idx_companies_website_trgm";
DROP INDEX IF EXISTS "public"."idx_companies_phone_trgm";
DROP INDEX IF EXISTS "public"."idx_tasks_title_trgm";
DROP INDEX IF EXISTS "public"."idx_tasks_description_trgm";
DROP INDEX IF EXISTS "public"."idx_contacts_full_name_trgm";
DROP INDEX IF EXISTS "public"."idx_leads_full_name_trgm";
