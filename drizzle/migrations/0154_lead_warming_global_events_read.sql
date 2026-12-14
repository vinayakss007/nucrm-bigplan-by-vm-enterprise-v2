/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0154: system (global) lead-warming events must be readable by every tenant.
--
-- 0031's tenant_isolation policy on lead_warming_events compared tenant_id to
-- app.current_tenant only (plus the super-admin escape). seedSystemEvents()
-- stores the built-in festival calendar with tenant_id NULL, so no tenant could
-- ever read those rows and the warming sweep never fired on a festival.
--
-- Split the policy: SELECT additionally allows the global rows; every write
-- (and every other tenant's rows) stays confined to the caller's tenant.

DROP POLICY IF EXISTS tenant_isolation ON lead_warming_events;

CREATE POLICY lead_warming_events_tenant_select ON lead_warming_events
  FOR SELECT
  USING (
    tenant_id IS NULL
    OR tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid
    OR COALESCE(NULLIF(current_setting('app.is_super_admin', true), '')::boolean, false)
  );

CREATE POLICY lead_warming_events_tenant_write ON lead_warming_events
  FOR ALL
  USING (
    tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid
    OR COALESCE(NULLIF(current_setting('app.is_super_admin', true), '')::boolean, false)
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid
    OR COALESCE(NULLIF(current_setting('app.is_super_admin', true), '')::boolean, false)
  );
