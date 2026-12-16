/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { RateLimiter } from '@/lib/rate-limit';

/**
 * One per-tenant provisioning budget shared by every SCIM write (#4766).
 *
 * SCIM tokens are not browser sessions and are not covered by session limits;
 * mass provisioning is the primary abuse vector. Keyed by tenant so one
 * workspace's IdP cannot exhaust another's. 30 writes / 60s.
 */
export const scimProvisionLimiter = new RateLimiter({ max: 30, window: 60 });
