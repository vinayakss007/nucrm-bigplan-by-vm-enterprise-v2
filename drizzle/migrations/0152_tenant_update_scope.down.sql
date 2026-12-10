/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- Revert 0152: remove the defense-in-depth workspace scope trigger.

DROP TRIGGER IF EXISTS tenants_update_scope ON tenants;
--> statement-breakpoint
DROP FUNCTION IF EXISTS enforce_tenant_update_scope();
