/*! NuCRM Enterprise — Issue #4266: index two unindexed single-column FKs */
-- approval_rules.created_by -> users.id ON DELETE SET NULL (table created in 0148, after 0118's sweep)
-- field_snapshots.created_by -> users.id ON DELETE SET NULL (missed by 0118)
-- Without a child index PostgreSQL seq-scans on referential checks (ON DELETE SET NULL) and child->users joins.
-- Online builds (CONCURRENTLY) outside a transaction; scripts/migrate.ts routes these through
-- applyMigrationFile (#3301). A failed concurrent build leaves an INVALID shell; re-running is safe
-- because `IF NOT EXISTS` then skips it — sweep `pg_index.indisvalid=false` manually if the build fails.
-- Naming `<table>_<col>_fk_idx`, <=63 chars, no collisions; reversible.
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS approval_rules_created_by_fk_idx ON approval_rules (created_by);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS field_snapshots_created_by_fk_idx ON field_snapshots (created_by);
