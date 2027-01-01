-- Down for 0164: drop the case-insensitive host guards. The routes' read
-- checks remain; tenants_custom_domain_unique_live (0144) still refuses an
-- exact-case custom-domain duplicate. Subdomains lose their only guard.
DROP INDEX CONCURRENTLY IF EXISTS "uq_tenants_custom_domain_lower_live";
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "uq_tenants_subdomain_lower_live";
