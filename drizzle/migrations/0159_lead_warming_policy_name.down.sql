-- Down for 0159: restore the policy name 0154 created.
ALTER POLICY tenant_isolation ON lead_warming_events
  RENAME TO lead_warming_events_tenant_write;
