/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The `backup` queue contract: payload/result types and enqueue options.
 *
 * Kept free of runtime imports so an enqueuing route (POST /api/cron/backup,
 * /api/cron/backup-verify and /api/cron/auto-backup, reachable with only the
 * cron secret) does not pull the worker-side job body
 * (backup-service, critical-data-capture, audit) into its import graph. The
 * portal RLS-context guard (#3312) counts every contextless read reachable
 * from such a route.
 */
export type BackupJobPayload =
  | {
      kind: 'create';
      backupType: 'full' | 'schema' | 'selective';
      tenantId?: string;
      adminId: string;
      adminEmail: string;
    }
  | { kind: 'restore'; backupId: string; adminId: string; adminEmail: string }
  // The nightly dump from POST /api/cron/backup (scheduled-backup.ts).
  | { kind: 'scheduled'; backupType: 'full' | 'schema' | 'selective' }
  // Full-database pg_restore from POST /api/superadmin/restore (database-restore.ts).
  | { kind: 'database-restore'; backupId: string; adminId: string; adminEmail: string }
  // Restore verification of the latest backup from POST /api/cron/backup-verify
  // (backup-verify-job.ts, #5307).
  | { kind: 'verify' }
  // The hourly per-tenant exports from POST /api/cron/auto-backup
  // (auto-backup-job.ts, #5307).
  | { kind: 'auto-backup' };

/** Result of a full-database restore job (lib/backups/database-restore.ts). */
export interface DatabaseRestoreResult {
  kind: 'database-restore';
  backupId: string;
  durationMs: number;
  /** The pre-restore dump of the data that was replaced. */
  safetyBackup: { id: string; filename: string; storagePath: string; storageType: string };
}

export type BackupJobResult =
  | { kind: 'create'; backupId: string; filename: string; sizeBytes: number }
  | { kind: 'restore'; success: boolean; message: string }
  | ({ kind: 'scheduled' } & Record<string, unknown>)
  | DatabaseRestoreResult
  | ({ kind: 'verify' } & Record<string, unknown>)
  | ({ kind: 'auto-backup' } & Record<string, unknown>);

/**
 * A dump or restore is never retried automatically. A second pg_dump after a
 * failure doubles the load for the same refusal, and a second restore could
 * apply the same rows twice. The operator retries from the console.
 */
export const BACKUP_JOB_OPTIONS = { attempts: 1 } as const;

/**
 * The refusal an enqueuing route answers when no worker drains the backup
 * queue, or the queue refused the job (#4993, #5307). Kept here, as plain data,
 * so the cron routes answer with the same code as lib/backups/backup-error.ts
 * without importing it: backup-error pulls backup-service into the import graph.
 */
export const BACKUP_WORKER_UNAVAILABLE = {
  code: 'BACKUP_WORKER_UNAVAILABLE',
  status: 503,
  /** Appended to what did not start, e.g. "Backup verification not started: ". */
  reason: 'the background worker that runs backups is not running or the job queue is unavailable. Start the worker (and Redis) and re-run.',
} as const;
