/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Public-endpoint rate limiting (#4506).
 *
 * This module used to be a process-local in-memory limiter ("suitable for
 * single-instance deployments"): anonymous-write surfaces (tracking pixels,
 * chat widget, visitor tracking, SMS/e-signature webhooks) multiplied their
 * budget by replica count and reset on every restart. It now delegates to
 * the Redis-backed `checkRateLimit` in lib/rate-limit.ts (the same limiter
 * forms/leads-public already use), keeping the small
 * `{ max, windowMs, prefix }` call shape those routes use. The export name
 * is unchanged so call sites and test mocks keep their seams; the function
 * is async now — callers must await it.
 *
 * Failure mode follows checkRateLimit: a config-lookup failure fails closed
 * at FAIL_CLOSED_MAX per window, never open.
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit } from './rate-limit';

/**
 * Check rate limit for a given IP.
 * Returns null if allowed, or a 429 NextResponse if rate limited.
 *
 * @param req - The incoming request
 * @param opts - Configuration options
 * @param opts.max - Maximum requests per window (default: 100)
 * @param opts.windowMs - Time window in milliseconds (default: 60000 = 1 minute)
 * @param opts.prefix - Key prefix isolating this endpoint's bucket
 */
export async function checkPublicRateLimit(
  req: NextRequest,
  opts: { max?: number; windowMs?: number; prefix?: string } = {}
): Promise<NextResponse | null> {
  const { max = 100, windowMs = 60_000, prefix = 'public' } = opts;
  return checkRateLimit(req, {
    action: prefix,
    max,
    windowMinutes: windowMs / 60_000,
  });
}
