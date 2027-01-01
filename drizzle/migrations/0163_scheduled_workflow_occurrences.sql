-- 0163: claim each scheduled-workflow occurrence exactly once.
--
-- lib/automation/scheduled-workflows.ts decided "already ran" by reading
-- `workflow_executions` for a row at or after the occurrence minute, then
-- executed. The read and the run were two steps, so two sweeps that both read
-- before either wrote ran the same occurrence twice. The cron advisory lock
-- narrows that window but does not remove it (a process without the lock, a
-- lock released early, a manual run).
--
-- `scheduled_workflow_occurrences` is the claim: the runner inserts
-- (workflow_id, scheduled_for) with ON CONFLICT DO NOTHING RETURNING before it
-- executes, and only the session that got a row back runs the workflow.
-- `scheduled_for` is the cron tick the occurrence belongs to (UTC minute,
-- seconds and milliseconds zero), so every sweep that sees the same occurrence
-- computes the same key.
--
-- No soft delete: a claim is a fact about a tick, never edited or retired, and
-- the unique index is absolute. Rows go with their workflow (ON DELETE cascade).
--
-- Tenant-scoped: FORCE RLS with the fail-closed tenant_isolation policy (0039 /
-- 0157 shape). The runner writes inside sweepTenants' per-tenant pin.
--
-- All indexes are CONCURRENTLY (#3301 / check-migration-chain). Idempotent:
-- IF NOT EXISTS / DROP POLICY IF EXISTS on every statement.

CREATE TABLE IF NOT EXISTS "scheduled_workflow_occurrences" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "workflow_id" uuid NOT NULL REFERENCES "workflows"("id") ON DELETE cascade,
  "scheduled_for" timestamptz NOT NULL,
  "claimed_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "uq_scheduled_workflow_occurrences" ON "scheduled_workflow_occurrences" ("workflow_id", "scheduled_for");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_scheduled_workflow_occurrences_tenant" ON "scheduled_workflow_occurrences" ("tenant_id");
--> statement-breakpoint
ALTER TABLE "scheduled_workflow_occurrences" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "scheduled_workflow_occurrences" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "scheduled_workflow_occurrences";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduled_workflow_occurrences"
  FOR ALL
  USING (
    tenant_id IS NULL
    OR tenant_id = (
      CASE
        WHEN NULLIF(current_setting('app.current_tenant', true), '') IS NULL THEN NULL
        ELSE NULLIF(current_setting('app.current_tenant', true), '')::uuid
      END
    )
  )
  WITH CHECK (
    tenant_id IS NULL
    OR tenant_id = (
      CASE
        WHEN NULLIF(current_setting('app.current_tenant', true), '') IS NULL THEN NULL
        ELSE NULLIF(current_setting('app.current_tenant', true), '')::uuid
      END
    )
  );
