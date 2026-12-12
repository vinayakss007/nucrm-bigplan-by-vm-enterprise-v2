/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The `ok` flag inside a cron route's JSON body, or null when the body does
 * not carry a boolean one.
 *
 * HTTP status alone cannot be the success signal for cron runs: most sweep
 * routes answer 200 with `{ ok: false, ... }` when a tenant failed (#51/#58
 * honesty pattern), and every consumer that keys on status only — the run
 * ledger in cron-lock.ts, scripts/cron-scheduler.ts, deploy/cron/run-cron.sh
 * — recorded those runs as successes. `scripts/fire-cron.mts` already parsed
 * the body; this is the same check at the other three choke points.
 *
 * Null (non-JSON body, or no boolean `ok`) means "status governs" — legacy
 * shapes without the field keep their previous meaning instead of flipping
 * to failure on a technicality. An explicit `ok: false` on a 200 is a
 * failed run no matter what the status says.
 */
export function cronBodyOkFlag(bodyText: string): boolean | null {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const ok = (parsed as Record<string, unknown>)['ok'];
      if (typeof ok === 'boolean') return ok;
    }
  } catch {
    /* non-JSON body: status governs */
  }
  return null;
}
