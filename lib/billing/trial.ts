/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Length of the trial a new workspace gets at signup when the
 * `DEFAULT_TRIAL_DAYS` env var is unset. The signup handler
 * (lib/auth/api-handlers.ts) falls back to the same value, and
 * tests/unit/auth-pages-truth-audit.test.ts fails if the two drift apart.
 *
 * Client-safe: a plain constant with no imports, so the signup page can show
 * the real trial length instead of a "free forever" promise.
 */
export const DEFAULT_TRIAL_DAYS = 14;
