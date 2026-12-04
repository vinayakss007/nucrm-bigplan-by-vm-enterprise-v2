/*! NuCRM Enterprise — Issue #4266 down: drop the 2 FK-support indexes. Plain DROP INDEX is safe in a tx. */
DROP INDEX IF EXISTS "public"."approval_rules_created_by_fk_idx";
--> statement-breakpoint
DROP INDEX IF EXISTS "public"."field_snapshots_created_by_fk_idx";
