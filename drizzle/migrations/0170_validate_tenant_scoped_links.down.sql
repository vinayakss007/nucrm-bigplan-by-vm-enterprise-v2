/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0170 down: intentionally a no-op (same reasoning as 0117's down). Postgres
-- has no "un-validate": reverting means DROP + ADD ... NOT VALID, which opens a
-- window with no cross-workspace check at all. A validated FK is strictly
-- safer, so there is nothing to roll back to. The cleared links are not
-- restored either: they pointed at rows in another workspace, which the owning
-- workspace could never read. Removing the FKs themselves is 0169's down.
