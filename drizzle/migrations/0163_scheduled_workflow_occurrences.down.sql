-- 0163 rollback: remove the scheduled-workflow occurrence claims.
--
-- The runner then has no claim to insert; roll the code back with it. The
-- index and policy go with the table. Safe to re-run.

DROP TABLE IF EXISTS "scheduled_workflow_occurrences";
