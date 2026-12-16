/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/** Wait-node arithmetic, split out of workflow-executor.ts under the size ratchet. */

/** The executor runs inline in a request, so it never blocks longer than this. */
export const MAX_WAIT_MS = 60_000;

/**
 * `duration` + `unit` → milliseconds, capped, with whether the cap applied.
 *
 * `delayMs` is the UNCAPPED delay: #4755 uses it to decide whether the wait can
 * run inline at all or has to suspend the execution and resume later.
 */
export function waitDelayMs(
  duration: unknown,
  unit: unknown,
): { delayMs: number; effectiveDelayMs: number; capped: boolean } {
  let delayMs = 0;
  if (typeof duration === 'number' && duration > 0) {
    switch (String(unit || 'minutes').toLowerCase()) {
      case 'seconds': delayMs = duration * 1000; break;
      case 'hours': delayMs = duration * 3_600_000; break;
      case 'days': delayMs = duration * 86_400_000; break;
      default: delayMs = duration * 60_000; break;
    }
  }
  return { delayMs, effectiveDelayMs: Math.min(delayMs, MAX_WAIT_MS), capped: delayMs > MAX_WAIT_MS };
}
