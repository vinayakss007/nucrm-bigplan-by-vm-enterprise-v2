/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The backup_alerts writes of restore verification (`/api/cron/backup-verify`).
 *
 * Used by the worker-side job (backup-verify-job.ts). The route records a run
 * the worker never started (#5307) with its own deduplicated insert, because it
 * imports nothing from lib/backups but the job contract (portal RLS-context
 * guard, #3312).
 */
import { db } from '@/drizzle/db';
import { backupAlerts } from '@/drizzle/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { withSecurityContext } from '@/lib/db/rls';
import { logError } from '@/lib/errors-server';

/**
 * The alert types this job owns (#2600). `no_backup` is deliberately NOT in the
 * list: `app/api/cron/backup/route.ts` writes-then-resolves that one, and closing
 * it from here would mean a passing *verification* silently overstates that a
 * *dump* happened.
 */
export const VERIFY_ALERT_TYPES = ['no_backup_to_verify', 'verify_failed', 'verify_error'] as const;

/**
 * Record why verification did not pass, in a place an operator can actually look.
 *
 * Both writes need the super-admin GUC: backup_alerts and backup_records each have a
 * single FOR ALL policy whose USING clause is `is_super_admin`, and for an ALL-COMMANDS
 * policy Postgres reuses USING as WITH CHECK — so on the bare pool handle (lib/db/pool.ts
 * normalises every checkout to is_super_admin='false') the INSERT is refused with 42501.
 * The old code wrapped that insert in `.catch(() => {})`, so every nightly
 * failure vanished: run-cron.sh discards the response body, so nothing was left behind
 * anywhere.
 *
 * #2600 also makes the write idempotent. The same nightly condition (no completed
 * backup) used to add a fresh unresolved row every 04:00: 13 `no_backup_to_verify`
 * rows for 13 nights of one cause, which reads as 13 incidents to whoever finally
 * looks. One open row per alert type is the durable signal; `resolveVerifyAlerts`
 * is what lets the next one be written. `cron/backup-health` guards its own inserts
 * the same way. The duplicate check itself reads on the bare handle, which is safe
 * here: `backup_alerts_read_all` gives SELECT to every role (qual `true`), so the
 * guard sees the open rows another job wrote.
 */
export async function recordFailure(alertType: string, message: string): Promise<void> {
  try {
    const open = await db.query.backupAlerts.findFirst({
      columns: { id: true },
      where: and(eq(backupAlerts.alertType, alertType), eq(backupAlerts.resolved, false)),
    });
    if (!open) {
      await withSecurityContext((tx) => tx.insert(backupAlerts).values({ alertType, message }));
    }
  } catch (err) {
    void logError({ error: err, context: 'cron/backup-verify alert insert', level: 'warning', metadata: { alertType } });
  }
  void logError({ error: new Error(message), context: 'cron/backup-verify', level: 'warning', metadata: { alertType } });
}

/**
 * A verification that passed is the proof the alert condition is over, so this job
 * closes the alerts it owns. Before #2600 the only `resolved = true` write in the
 * repo was in `cron/backup`, which has no line in `deploy/cron/crontab` and filters
 * on `alert_type = 'no_backup'` — so verify-family rows were unresolvable by
 * construction, and stayed open even after a restore proved the backup good.
 */
export async function resolveVerifyAlerts(): Promise<void> {
  try {
    await withSecurityContext((tx) => tx
      .update(backupAlerts)
      .set({ resolved: true, resolvedAt: new Date(), updatedAt: new Date() })
      .where(and(
        eq(backupAlerts.resolved, false),
        inArray(backupAlerts.alertType, [...VERIFY_ALERT_TYPES]),
      )));
  } catch (err) {
    // Closing the alert trail is bookkeeping; it must not turn a passing
    // verification into a 500 the scheduler reports as a failure.
    void logError({ error: err, context: 'cron/backup-verify alert resolve', level: 'warning' });
  }
}

