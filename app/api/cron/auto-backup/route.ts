/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { verifyCronSecret } from '@/lib/auth/cron';
import { sendAlertEmail } from '@/lib/email/alerts';
import { BACKUP_JOB_OPTIONS, BACKUP_WORKER_UNAVAILABLE, type BackupJobPayload } from '@/lib/backups/backup-job-contract';
import { apiFail } from '@/lib/api/api-envelope';

/**
 * Automated Backup Scheduler
 *
 * Called by cron every hour. #5307: the per-tenant exports run in the backup
 * worker (lib/backups/auto-backup-job.ts), not in this request, which the
 * scheduler abandons after 120 s while a run over every tenant may take far
 * longer. The route checks the secret and the lock, then enqueues an
 * `auto-backup` job on the backup queue and answers 202 with its id.
 *
 * Usage: curl -H "x-cron-secret: $CRON_SECRET" http://localhost:3000/api/cron/auto-backup
 */
async function cronRouteHandler(req: NextRequest) {
  const verified = await verifyCronSecret(req, { job: 'auto-backup' });
  if (!verified) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:auto-backup', 3600);
  if (refusal) return refusal;

  // A job nobody drains would leave every due tenant without its backup and
  // without a signal, so a missing worker is reported (log + super-admin email)
  // and answered 503, as cron/backup does.
  const notStarted = async (err: unknown) => {
    // Only the job contract is imported from lib/backups (#3312 import graph).
    const failure = {
      code: BACKUP_WORKER_UNAVAILABLE.code,
      status: BACKUP_WORKER_UNAVAILABLE.status,
      message: `Auto-backup not started: ${BACKUP_WORKER_UNAVAILABLE.reason}`,
    };
    void logError({ error: err, context: 'cron/auto-backup not started', metadata: { code: failure.code } });
    const alerted = await sendAlertEmail(
      'Auto-backup not started',
      `The hourly tenant auto-backup was not queued: ${failure.message}`,
    );
    if (!alerted.success) {
      void logError({
        error: new Error(`Auto-backup not-started email not delivered: ${alerted.error ?? 'provider failure'}`),
        context: 'cron/auto-backup not-started email',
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
    const payload: BackupJobPayload = { kind: 'auto-backup' };
    jobId = await enqueueJob('backup', payload, BACKUP_JOB_OPTIONS);
  } catch (err) {
    void logError({ error: err, context: 'cron/auto-backup enqueue', level: 'warning' });
    return await notStarted(err);
  }

  return NextResponse.json({ ok: true, queued: true, jobId }, { status: 202 });
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
// Declared before the GET alias so `export const GET = POST` binds a defined
// binding (the footer form tripped the TDZ — this route serves GET too).
export const POST = instrumentCronRun('auto-backup', cronRouteHandler);

export const GET = POST;
