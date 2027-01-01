/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- Down for 0173: intentionally a no-op.
--
-- 0173 only fills field_options on select custom-field definitions that had
-- none. After it runs, a backfilled array cannot be told apart from the same
-- options an admin then edited or re-saved in Settings → Custom fields, and
-- existing records may already store values chosen from those options. Deleting
-- the arrays on rollback would blank the dropdowns and invalidate those
-- records. To undo the data change for one field, edit its options in Settings
-- → Custom fields.
SELECT 1;
