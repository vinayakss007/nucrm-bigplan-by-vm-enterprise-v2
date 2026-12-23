-- 0154 split lead_warming_events' single `tenant_isolation` policy into a
-- SELECT policy (which additionally admits the global festival rows,
-- tenant_id IS NULL) and an ALL policy that confines every write.
--
-- The write policy IS this table's tenant isolation policy, but it kept the
-- ad-hoc name `lead_warming_events_tenant_write`, so `npm run db:verify-isolation`
-- reports the table as missing a tenant_isolation policy on an otherwise
-- correct database. Rename only: the USING/WITH CHECK expressions, and the
-- global-row read exception 0154 documents, are unchanged.
ALTER POLICY lead_warming_events_tenant_write ON lead_warming_events
  RENAME TO tenant_isolation;
