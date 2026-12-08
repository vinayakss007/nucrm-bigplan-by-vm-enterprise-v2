/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
// #4301: `app/api/super-admin/*` legacy alias for the real handler in
// `app/api/superadmin/<name>/route.ts`; returning `{ data: [], total: 0 }` was
// indistinguishable from an empty platform. Re-export `GET`.
export { GET } from '@/app/api/superadmin/announcements/route';
