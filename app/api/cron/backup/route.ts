/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { backupFailure, BACKUP_ERROR_CODES } from '@/lib/backups/backup-error';
import { BACKUP_JOB_OPTIONS, type BackupJobPayload } from '@/lib/backups/backup-job-contract';
import { reportBackupFailure } from '@/lib/backups/scheduled-backup';
import { apiFail } from '@/lib/api/api-envelope';

// Called daily by cron. Database audit H1: the dump, encryption and upload run in
// the backup worker (lib/backups/scheduled-backup.ts), not in this request,
// which the scheduler abandons after 120 s while pg_dump may take 600 s.
async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'backup' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1255): never run two backups concurrently.
  const refusal = await refuseIfCronLockHeld('cron:backup', 7200);
  if (refusal) return refusal;

  const requestedType = new URL(request.url).searchParams.get('type') || 'full';
  // Validated before it reaches either the backup_records enum or the filename:
  // the old code interpolated `?type=` straight into
  // `nucrm_${backupType}_${timestamp}`, so `?type=../../x` escaped the backup dir.
  if (!['full', 'schema', 'selective'].includes(requestedType)) {
    const invalid = backupFailure(BACKUP_ERROR_CODES.TYPE_INVALID);
    return NextResponse.json({ error: invalid.message, code: invalid.code }, { status: invalid.status });
  }
  const backupType = requestedType as 'full' | 'schema' | 'selective';

  // Same queue and refusal as the super-admin backup (#4993). A job nobody
  // drains would leave the night without a backup and without a signal, so a
  // missing worker is reported like any other failed backup.
  const notStarted = async (err: unknown) => {
    const classified = await reportBackupFailure(err, {
      filename: `nucrm_${backupType} (not started)`,
      durationMs: 0,
      as: backupFailure(BACKUP_ERROR_CODES.WORKER_UNAVAILABLE),
    });
    return NextResponse.json({ error: classified.message, code: classified.code }, { status: classified.status });
  };

  const { enqueueJob, getWorkerHeartbeat } = await import('@/lib/queue/index');
  let jobId: string;
  try {
    const heartbeat = await getWorkerHeartbeat();
    if (heartbeat?.workers?.['backup'] !== true) {
      return await notStarted(new Error('No worker reports the backup queue running'));
    }
    const payload: BackupJobPayload = { kind: 'scheduled', backupType };
    jobId = await enqueueJob('backup', payload, BACKUP_JOB_OPTIONS);
  } catch (err) {
    void logError({ error: err, context: 'cron/backup enqueue', level: 'warning' });
    return await notStarted(err);
  }

  return NextResponse.json({ ok: true, queued: true, jobId, backup_type: backupType }, { status: 202 });
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('backup', cronRouteHandler);
