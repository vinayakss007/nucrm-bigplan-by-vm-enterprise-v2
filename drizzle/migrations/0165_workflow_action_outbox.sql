-- 0165: a durable outbox for the workflow sends deferred by #5287.
--
-- The executor queues external sends (email, SMS, WhatsApp, webhook,
-- notification) while it walks the graph inside a transaction and delivers
-- them after that transaction commits (lib/automation/workflow-action-node.ts
-- DeferredAction, deliverDeferredActions). The queue lived only in process
-- memory, so a crash, deploy or timeout between the commit and the delivery
-- lost every queued send, and the run stayed 'running' forever.
--
-- `workflow_action_outbox` holds each queued send as a row, inserted on the
-- same transaction that queues it: a rolled-back segment leaves no row, a
-- committed one leaves a row that something will deliver. `payload` is the
-- resolved send (recipient, subject, body, URL) so delivery does not depend on
-- the walk's memory.
--
-- Delivery claims a row with
--   UPDATE ... SET status = 'sending' WHERE id = $1 AND status = 'pending' RETURNING
-- and only the session that got the row back sends it, so the in-process
-- delivery and the resume-workflow-waits sweep (rows still pending after ten
-- minutes) never both send one row. A row then ends 'sent' or 'failed'. A row
-- stuck in 'sending' (the worker died mid-send) is not resent: the sweep marks
-- it 'failed' with "outcome unknown" after an hour (at most once).
-- `claimed_by` records which path delivered it ('inline' or 'sweep'), which the
-- run's final status uses to count failures exactly once. `created_at`
-- defaults to clock_timestamp(), not now(), so the rows one transaction queues
-- keep the graph's order and the sweep sends them in it.
--
-- No soft delete: a row is a delivery record. Rows go with their run
-- (ON DELETE cascade).
--
-- Tenant-scoped: FORCE RLS with the fail-closed tenant_isolation policy (0163
-- shape). Inserts run on the run's tenant-bound transaction; the sweep runs
-- inside sweepTenants' per-tenant pin.
--
-- All indexes are CONCURRENTLY (#3301 / check-migration-chain). Idempotent:
-- IF NOT EXISTS / DROP ... IF EXISTS on every statement.

CREATE TABLE IF NOT EXISTS "workflow_action_outbox" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "execution_id" uuid NOT NULL REFERENCES "workflow_executions"("id") ON DELETE cascade,
  "action_type" text NOT NULL,
  "payload" jsonb NOT NULL,
  "data" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "undo" jsonb,
  "status" text NOT NULL DEFAULT 'pending',
  "claimed_by" text,
  "error" text,
  "created_at" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "claimed_at" timestamptz,
  "completed_at" timestamptz,
  CONSTRAINT "chk_workflow_action_outbox_status" CHECK ("status" IN ('pending', 'sending', 'sent', 'failed')),
  CONSTRAINT "chk_workflow_action_outbox_claimed_by" CHECK ("claimed_by" IS NULL OR "claimed_by" IN ('inline', 'sweep'))
);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_workflow_action_outbox_execution" ON "workflow_action_outbox" ("execution_id");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_workflow_action_outbox_status_created" ON "workflow_action_outbox" ("status", "created_at");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_workflow_action_outbox_tenant" ON "workflow_action_outbox" ("tenant_id");
--> statement-breakpoint
ALTER TABLE "workflow_action_outbox" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "workflow_action_outbox" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "workflow_action_outbox";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow_action_outbox"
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
