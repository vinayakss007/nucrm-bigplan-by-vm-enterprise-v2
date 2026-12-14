/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- Down for 0154: restore 0031's single FOR ALL policy on lead_warming_events.

DROP POLICY IF EXISTS lead_warming_events_tenant_write ON lead_warming_events;
DROP POLICY IF EXISTS lead_warming_events_tenant_select ON lead_warming_events;

CREATE POLICY tenant_isolation ON lead_warming_events
  USING (
    tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid
    OR NULLIF(current_setting('app.is_super_admin', true), '')::boolean = true
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid
    OR NULLIF(current_setting('app.is_super_admin', true), '')::boolean = true
  );
