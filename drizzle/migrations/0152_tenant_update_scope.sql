/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0152: confine ordinary authenticated UPDATEs on tenants to the active workspace.
--
-- 0054's tenants_authenticated_update checks only that app.current_user is
-- non-empty. Shipped routes independently filter `WHERE id = ctx.tenantId`;
-- but PostgreSQL itself would let any authenticated session update another
-- workspace when that predicate was absent. Billing webhooks run inside
-- withBillingWebhookContext(tenantId, …), which sets app.current_tenant to
-- exactly the claimed workspace. The separate tenants_super_admin_update policy
-- remains unchanged, and app.is_super_admin keeps its existing escape.
--
-- A trigger checks OLD and NEW row ids as well as incoming WHERE clauses. It
-- requires both to equal app.current_tenant for ordinary callers, preventing a
-- caller from reaching another tenant by omitting its own WHERE clause or by
-- changing id. Leave RLS policy checks in place; this adds defense in depth.

CREATE OR REPLACE FUNCTION enforce_tenant_update_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  active_tenant text := lower(NULLIF(current_setting('app.current_tenant', true), ''));
  super_admin boolean := COALESCE(NULLIF(current_setting('app.is_super_admin', true), '')::boolean, false);
BEGIN
  IF super_admin THEN
    RETURN NEW;
  END IF;

  -- With no authenticated actor RLS refuses the write. Leave that refusal to
  -- RLS rather than adding a second, differently-shaped error. A never-set
  -- GUC reads NULL here, not '' (only the app pool normalizes unset GUCs to
  -- '' at checkout) — `= ''` is NULL on a bare connection and would fall
  -- through to the raise below, which is how this revision broke the
  -- FORCE-RLS webhook integration suite's admin-pool updates. NULLIF covers
  -- both spellings of "no actor".
  IF NULLIF(current_setting('app.current_user', true), '') IS NULL THEN
    RETURN NEW;
  END IF;

  IF OLD.id::text IS DISTINCT FROM active_tenant
     OR NEW.id::text IS DISTINCT FROM active_tenant THEN
    RAISE EXCEPTION 'tenant update outside active workspace'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS tenants_update_scope ON tenants;
--> statement-breakpoint
CREATE TRIGGER tenants_update_scope
BEFORE UPDATE ON tenants
FOR EACH ROW
EXECUTE FUNCTION enforce_tenant_update_scope();
