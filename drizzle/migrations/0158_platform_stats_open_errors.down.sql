/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- Down for 0158: restore 0032's definition, where unresolved_errors counted
-- every unresolved row regardless of level.

CREATE OR REPLACE FUNCTION public.platform_stats()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  result jsonb;
BEGIN
  SELECT jsonb_build_object(
    'mrr', COALESCE((
      SELECT SUM(p.price_monthly::numeric)
      FROM tenants t
      JOIN plans p ON p.id = t.plan_id
      WHERE t.status = 'active' AND t.deleted_at IS NULL
    ), 0),
    'active_tenants', COALESCE((
      SELECT COUNT(*)::int
      FROM tenants
      WHERE status = 'active' AND deleted_at IS NULL
    ), 0),
    'trialing', COALESCE((
      SELECT COUNT(*)::int
      FROM tenants
      WHERE status = 'trialing' AND deleted_at IS NULL
    ), 0),
    'total_users', COALESCE((
      SELECT COUNT(*)::int
      FROM users
      WHERE deleted_at IS NULL
    ), 0),
    'unresolved_errors', COALESCE((
      SELECT COUNT(*)::int
      FROM error_logs
      WHERE resolved = false
    ), 0)
  ) INTO result;
  RETURN result;
END;
$function$;
