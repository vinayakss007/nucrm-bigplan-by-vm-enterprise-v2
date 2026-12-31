/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- Down for 0171: intentionally a no-op.
--
-- 0171 only adds grants and roles. After it runs, a grant it added cannot be
-- told apart from the same grant an admin added later, and a manager or viewer
-- role it created may since have been assigned to members (tenant_members.role_id
-- is ON DELETE SET NULL, so deleting it would silently strip their role).
-- Reverting the data would therefore revoke access admins may rely on. To
-- narrow the sales rep role again, edit it in Settings → Roles.
SELECT 1;
