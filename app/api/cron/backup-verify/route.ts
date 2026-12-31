/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { logError } from '@/lib/errors-server';
import { alertSuperAdmin } from '@/lib/email/service';
import { db } from '@/drizzle/db';
import { backupAlerts } from '@/drizzle/schema';
import { and, eq } from 'drizzle-orm';
import { withSecurityContext } from '@/lib/db/rls';
import { BACKUP_JOB_OPTIONS, BACKUP_WORKER_UNAVAILABLE, type BackupJobPayload } from '@/lib/backups/backup-job-contract';
import { apiFail } from '@/lib/api/api-envelope';

/**
 * POST /api/cron/backup-verify
 *
 * Scheduled after each nightly backup. Proves that the most recent backup is
 * locatable, intact, restorable and useful (see lib/backups/backup-verify-job.ts).
 *
 * #5307: the download, decrypt and pg_restore into a scratch database run in
 * the backup worker, not in this request, which the scheduler abandons after
 * 120 s while a restore may take far longer. The route checks the secret and
 * the lock, then enqueues a `verify` job on the backup queue and answers 202
 * with its id. The job records its result in backup_records.last_verified_at /
 * verified_ok and in backup_alerts, exactly as the route did.
 */
async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'backup-verify' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1255): the verify restore is expensive (spins up
  // a scratch DB) — never run two concurrently.
  const refusal = await refuseIfCronLockHeld('cron:backup-verify', 7200);
  if (refusal) return refusal;

  // A job nobody drains would leave the backup unverified without a signal, so
  // a missing worker is recorded as a verify_error alert, emailed, and answered
  // 503, as cron/backup does.
  // The route imports nothing from lib/backups but the job contract, so the
  // job body stays out of this cron-secret route's import graph (#3312); the
  // one alert row is written here, deduplicated like recordFailure does (#2600).
  const notStarted = async (err: unknown) => {
    const failure = {
      code: BACKUP_WORKER_UNAVAILABLE.code,
      status: BACKUP_WORKER_UNAVAILABLE.status,
      message: `Backup verification not started: ${BACKUP_WORKER_UNAVAILABLE.reason}`,
    };
    void logError({ error: err, context: 'cron/backup-verify not started', metadata: { code: failure.code } });
    try {
      const open = await db.query.backupAlerts.findFirst({
        columns: { id: true },
        where: and(eq(backupAlerts.alertType, 'verify_error'), eq(backupAlerts.resolved, false)),
      });
      if (!open) {
        await withSecurityContext((tx) => tx.insert(backupAlerts).values({ alertType: 'verify_error', message: failure.message }));
      }
    } catch (alertErr) {
      void logError({ error: alertErr, context: 'cron/backup-verify alert insert', level: 'warning', metadata: { alertType: 'verify_error' } });
    }
    const alerted = await alertSuperAdmin(
      'Backup verification not started',
      `The backup restore verification was not queued: ${failure.message}`,
    );
    if (!alerted.success) {
      void logError({
        error: new Error(`Verify not-started alert not delivered: ${alerted.error ?? 'provider failure'}`),
        context: 'backup-verify:not-started-alert',
        level: 'warning',
      });
    }
    return NextResponse.json({ ok: false, error: failure.message, code: failure.code }, { status: failure.status });
  };

  const { enqueueJob, getWorkerHeartbeat } = await import('@/lib/queue/index');
  let jobId: string;
  try {
    const heartbeat = await getWorkerHeartbeat();
    if (heartbeat?.workers?.['backup'] !== true) {
      return await notStarted(new Error('No worker reports the backup queue running'));
    }
    const payload: BackupJobPayload = { kind: 'verify' };
    jobId = await enqueueJob('backup', payload, BACKUP_JOB_OPTIONS);
  } catch (err) {
    void logError({ error: err, context: 'cron/backup-verify enqueue', level: 'warning' });
    return await notStarted(err);
  }

  return NextResponse.json({ ok: true, queued: true, jobId }, { status: 202 });
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('backup-verify', cronRouteHandler);
