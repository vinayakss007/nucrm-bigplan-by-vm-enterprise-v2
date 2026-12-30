/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The `backup` queue contract: payload/result types and enqueue options.
 *
 * Kept free of runtime imports so an enqueuing route (POST /api/cron/backup,
 * reachable with only the cron secret) does not pull the worker-side job body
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
  | { kind: 'database-restore'; backupId: string; adminId: string; adminEmail: string };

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
  | DatabaseRestoreResult;

/**
 * A dump or restore is never retried automatically. A second pg_dump after a
 * failure doubles the load for the same refusal, and a second restore could
 * apply the same rows twice. The operator retries from the console.
 */
export const BACKUP_JOB_OPTIONS = { attempts: 1 } as const;
