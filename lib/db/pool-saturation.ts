/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * True when `err` is the pool failing to hand out a connection in time
 * (`DATABASE_CONNECTION_TIMEOUT_MS`) or a new connection timing out while it is
 * established. A saturated pool is a capacity event, not an application error:
 * the answer is 503 + Retry-After, not a 500 that files a code bug.
 *
 * drizzle wraps the driver error: the transaction's first statement surfaces as
 * `Failed query: begin` with the pg-pool error on `.cause`. Matching only the
 * outer message missed every wrapped one, so under load those requests answered
 * 500 (simulation load test, 2026-12-29).
 */
const SATURATION = /timeout exceeded when trying to connect|Connection terminated due to connection timeout/i;

export function isPoolSaturationError(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur; depth++) {
    if (cur instanceof Error && SATURATION.test(cur.message)) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}
