-- 0165 rollback: remove the workflow action outbox.
--
-- Queued sends then live only in process memory again; roll the code back with
-- it. Rows still 'pending' are dropped undelivered, so drain the outbox (let
-- the resume-workflow-waits sweep run) before rolling back. The indexes and
-- policy go with the table. Safe to re-run.

DROP TABLE IF EXISTS "workflow_action_outbox";
