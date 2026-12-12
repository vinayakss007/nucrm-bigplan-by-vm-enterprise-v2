/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- Down for 0153 (#4498): intentionally a no-op.
--
-- SHA-256 digests cannot be reversed to the raw bearer values, and every
-- value the up migration wrote is exactly what the application now computes
-- from a presented token — so the hashed rows remain the correct state for
-- the code that reads them. Rolling this migration back on its own would
-- only strand credentials the application can no longer match. To abandon
-- the hashing change, revert the application release instead and let the
-- rows be re-minted; existing tokens then expire/revoke naturally.
SELECT 1;
