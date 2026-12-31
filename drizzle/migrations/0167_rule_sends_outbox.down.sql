-- 0167 rollback: the outbox holds workflow sends only again.
--
-- Roll the code back with it: the engine then queues rule sends in memory.
-- Refuses while a rule send is still 'pending' or 'sending' (let the
-- resume-workflow-waits sweep drain them first); finished rule rows are
-- delivery records only and are deleted, since execution_id becomes NOT NULL
-- again. Safe to re-run.

DO $$
DECLARE
  open_rule_rows bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name = 'workflow_action_outbox' AND column_name = 'automation_run_id') THEN
    EXECUTE 'SELECT count(*) FROM "workflow_action_outbox" WHERE "automation_run_id" IS NOT NULL AND "status" IN (''pending'', ''sending'')'
      INTO open_rule_rows;
    IF open_rule_rows > 0 THEN
      RAISE EXCEPTION '0167 rollback: % rule send(s) are still pending or sending in workflow_action_outbox. Let the resume-workflow-waits sweep deliver them, then re-run.', open_rule_rows;
    END IF;
    EXECUTE 'DELETE FROM "workflow_action_outbox" WHERE "automation_run_id" IS NOT NULL';
  END IF;
END
$$;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "idx_workflow_action_outbox_automation_run";
--> statement-breakpoint
ALTER TABLE "workflow_action_outbox" DROP CONSTRAINT IF EXISTS "chk_workflow_action_outbox_one_run";
--> statement-breakpoint
ALTER TABLE "workflow_action_outbox" DROP COLUMN IF EXISTS "automation_run_id";
--> statement-breakpoint
ALTER TABLE "workflow_action_outbox" ALTER COLUMN "execution_id" SET NOT NULL;
