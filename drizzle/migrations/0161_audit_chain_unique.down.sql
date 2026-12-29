-- Down for 0161: drop the chain-fork guard. The chain stays valid; only the
-- database-level guarantee against a fork goes away.
DROP INDEX CONCURRENTLY IF EXISTS "uq_audit_logs_chain";
