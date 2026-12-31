-- 0167: the workflow outbox also holds rules-engine sends (#5377).
--
-- #5376 moved the rules engine's sends (email, SMS, WhatsApp, webhook,
-- notification, AI draft) after its transaction commits, through an in-memory
-- queue (lib/automation/rule-sends.ts). A crash, deploy or timeout between the
-- commit and the sends lost them, and the `automation_runs` row stayed
-- 'running'. The 0165 outbox could not hold them: `execution_id` was NOT NULL
-- and references `workflow_executions`.
--
-- Now an outbox row belongs to exactly one run, of either kind:
--   execution_id       -> workflow_executions (workflow sends, unchanged)
--   automation_run_id  -> automation_runs     (rule sends, new)
-- `chk_workflow_action_outbox_one_run` requires exactly one of the two. The
-- engine inserts a rule's sends on the rule's transaction, after its run row,
-- and delivers them after the commit with the same pending -> sending claim;
-- the resume-workflow-waits sweep delivers rows still pending after ten
-- minutes and writes the rule run's final status.
--
-- ON DELETE cascade, like execution_id: a row is a delivery record of its run
-- and goes when the run is hard-deleted (tenant purge). automation_runs is
-- soft-deleted otherwise, which leaves the rows to the #5341 retention purge.
--
-- The CHECK is added NOT VALID and validated in its own statement (every
-- existing row has execution_id). The index is partial (most rows are workflow
-- rows) and CONCURRENTLY (#3301); an INVALID leftover from an interrupted
-- build is dropped first so IF NOT EXISTS does not skip a broken index.
-- Idempotent: IF [NOT] EXISTS / DROP ... IF EXISTS on every statement.

ALTER TABLE "workflow_action_outbox" ALTER COLUMN "execution_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "workflow_action_outbox" ADD COLUMN IF NOT EXISTS "automation_run_id" uuid REFERENCES "automation_runs"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "workflow_action_outbox"
  DROP CONSTRAINT IF EXISTS "chk_workflow_action_outbox_one_run",
  ADD CONSTRAINT "chk_workflow_action_outbox_one_run" CHECK (num_nonnulls("execution_id", "automation_run_id") = 1) NOT VALID;
--> statement-breakpoint
ALTER TABLE "workflow_action_outbox" VALIDATE CONSTRAINT "chk_workflow_action_outbox_one_run";
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
              WHERE c.relname = 'idx_workflow_action_outbox_automation_run' AND NOT i.indisvalid) THEN
    EXECUTE 'DROP INDEX "idx_workflow_action_outbox_automation_run"';
  END IF;
END
$$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_workflow_action_outbox_automation_run" ON "workflow_action_outbox" ("automation_run_id") WHERE "automation_run_id" IS NOT NULL;
