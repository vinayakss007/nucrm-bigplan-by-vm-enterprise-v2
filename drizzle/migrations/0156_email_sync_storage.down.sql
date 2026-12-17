/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- Down for 0156: drop the synced mailbox tables (messages first, FK).

DROP TABLE IF EXISTS "email_messages";
DROP TABLE IF EXISTS "email_threads";
