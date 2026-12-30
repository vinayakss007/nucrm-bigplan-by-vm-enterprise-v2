-- 0164: one live workspace per subdomain and per custom domain (#5306).
--
-- PATCH /api/tenant/workspace and PUT /api/tenant/branding decided "taken" by
-- reading `tenants` and then writing. Two admins saving the same value at the
-- same moment both read "free" and both wrote, so two workspaces held one
-- host and lib/api/gateway.ts resolved it to whichever row it read first.
-- `subdomain` had no unique index at all; `custom_domain` had one (0144
-- tenants_custom_domain_unique_live) on the raw value, so 'CRM.example.com'
-- and 'crm.example.com' were two different domains to the database while DNS
-- and the gateway treat them as one.
--
-- The two partial unique indexes below are the rule: lower(value) is unique
-- among rows with deleted_at IS NULL, so a soft-deleted workspace frees its
-- host. The routes map the 23505 on these index names to their existing 409.
-- tenants_custom_domain_unique_live stays: it is implied by the lower() index
-- and dropping it is a separate change.
--
-- Existing duplicates are NOT rewritten: choosing which workspace keeps a host
-- is an operator decision. The first statement fails the migration with the
-- list of duplicates (value and workspace ids) so they can be resolved and the
-- migration re-run. It also drops an INVALID index of the same name, which a
-- CONCURRENTLY build leaves behind when a duplicate is written between the
-- check and the build, so the re-run rebuilds it instead of IF NOT EXISTS
-- skipping a broken index.
--
-- CONCURRENTLY (#3301): built without blocking writes, outside the runner's
-- transaction. Idempotent.

DO $$
DECLARE
  dup_subdomains text;
  dup_domains text;
BEGIN
  SELECT string_agg(format('%s -> %s', host, ids), '; ' ORDER BY host)
    INTO dup_subdomains
    FROM (
      SELECT lower("subdomain") AS host, string_agg("id"::text, ', ' ORDER BY "created_at", "id") AS ids
        FROM "tenants"
       WHERE "subdomain" IS NOT NULL AND "deleted_at" IS NULL
       GROUP BY lower("subdomain")
      HAVING count(*) > 1
    ) d;

  SELECT string_agg(format('%s -> %s', host, ids), '; ' ORDER BY host)
    INTO dup_domains
    FROM (
      SELECT lower("custom_domain") AS host, string_agg("id"::text, ', ' ORDER BY "created_at", "id") AS ids
        FROM "tenants"
       WHERE "custom_domain" IS NOT NULL AND "deleted_at" IS NULL
       GROUP BY lower("custom_domain")
      HAVING count(*) > 1
    ) d;

  IF dup_subdomains IS NOT NULL OR dup_domains IS NOT NULL THEN
    -- The list is in the message, not DETAIL: scripts/migrate-fresh.ts
    -- formatStatementError prints only the message's first line.
    RAISE EXCEPTION '0164_unique_tenant_domains: live workspaces share a host, resolve these (clear the value or soft-delete all but one workspace) and re-run. subdomain: % | custom_domain: %',
      coalesce(dup_subdomains, 'none'), coalesce(dup_domains, 'none');
  END IF;

  IF EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
              WHERE c.relname = 'uq_tenants_subdomain_lower_live' AND NOT i.indisvalid) THEN
    EXECUTE 'DROP INDEX "uq_tenants_subdomain_lower_live"';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
              WHERE c.relname = 'uq_tenants_custom_domain_lower_live' AND NOT i.indisvalid) THEN
    EXECUTE 'DROP INDEX "uq_tenants_custom_domain_lower_live"';
  END IF;
END
$$;
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "uq_tenants_subdomain_lower_live" ON "tenants" (lower("subdomain")) WHERE "subdomain" IS NOT NULL AND "deleted_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "uq_tenants_custom_domain_lower_live" ON "tenants" (lower("custom_domain")) WHERE "custom_domain" IS NOT NULL AND "deleted_at" IS NULL;
