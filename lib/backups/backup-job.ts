/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Backup and restore as background jobs (#4993).
 *
 * `POST /api/superadmin/backups` used to run pg_dump (and the critical-data
 * restore) inside the HTTP request. That held a web-process slot and a pooled
 * connection for the whole dump, and any proxy with a shorter timeout cut the
 * request while the server kept working, so the operator saw a failure for a
 * backup that may well have finished. The route now enqueues a `backup` job
 * and answers 202 with its id; the worker runs `runBackupJob` and the console
 * polls `GET /api/superadmin/backups?job=<id>`.
 *
 * Runs on a pinned connection with the super-admin GUC set, exactly as the
 * route did. Without the pin the GUC lands on one random pooled connection,
 * and the backup_records writes (tenant_isolation, PP-031) match nothing.
 */
import { eq } from 'drizzle-orm';
import { db } from '@/drizzle/db';
import { backupRecords } from '@/drizzle/schema';
import { withPinnedConnection } from '@/lib/db/request-connection';
import { setSuperAdminContext } from '@/lib/db/rls';
import { createBackup } from '@/lib/backups/backup-service';
import { logSuperAdminAction } from '@/lib/audit/super-admin';

export type { BackupJobPayload, BackupJobResult } from '@/lib/backups/backup-job-contract';
export { BACKUP_JOB_OPTIONS } from '@/lib/backups/backup-job-contract';
import type { BackupJobPayload, BackupJobResult } from '@/lib/backups/backup-job-contract';

export async function runBackupJob(payload: BackupJobPayload): Promise<BackupJobResult> {
  if (payload.kind === 'scheduled') {
    // Not pinned: the scheduled path scopes the super-admin context to each of
    // its own write transactions (withSecurityContext), as the route did.
    const { runScheduledBackup } = await import('@/lib/backups/scheduled-backup');
    const outcome = await runScheduledBackup(payload.backupType);
    // The failure is already recorded, logged and emailed; failing the job
    // keeps its state honest. Only the classified, body-safe text goes in.
    if (!outcome.ok) throw new Error(`${outcome.classified.code}: ${outcome.classified.message}`);
    return { kind: 'scheduled', ...outcome.body };
  }

  if (payload.kind === 'verify') {
    // Not pinned, like the route it came from: each write scopes its own
    // super-admin context (withSecurityContext). The failure is already
    // recorded (backup_alerts, log, email); failing the job keeps its state
    // honest without repeating the whole report.
    const { runBackupVerify } = await import('@/lib/backups/backup-verify-job');
    const outcome = await runBackupVerify();
    if (!outcome.ok) {
      const cause = typeof outcome.body.cause === 'string' ? outcome.body.cause : 'verify_failed';
      throw new Error(`Backup verification failed (${cause}); see backup_alerts and backup_records.verify_error`);
    }
    return { kind: 'verify', ...outcome.body };
  }

  if (payload.kind === 'auto-backup') {
    // runAutoBackup pins its own connection and sets the super-admin GUC.
    const { runAutoBackup } = await import('@/lib/backups/auto-backup-job');
    const outcome = await runAutoBackup();
    // Per-tenant failures are already recorded and emailed by the run.
    if (!outcome.ok) {
      const failed = (outcome.scheduled as { failedTenants?: string[]; errors?: number });
      throw new Error(`Auto-backup finished with ${failed.errors ?? 0} error(s); failed tenants: ${(failed.failedTenants ?? []).join(', ') || 'none recorded'}`);
    }
    return { kind: 'auto-backup', ...outcome };
  }

  return await withPinnedConnection(async () => {
    await setSuperAdminContext();

    if (payload.kind === 'database-restore') {
      const { restoreDatabaseFromBackup } = await import('@/lib/backups/database-restore');
      try {
        const result = await restoreDatabaseFromBackup({ backupId: payload.backupId, adminId: payload.adminId });
        // Written after the restore, so it lands in the restored audit table.
        await logSuperAdminAction({
          adminId: payload.adminId,
          adminEmail: payload.adminEmail,
          action: 'restore.executed',
          targetType: 'backup',
          targetId: payload.backupId,
          metadata: { via: 'backup-job', durationMs: result.durationMs, safetyBackup: result.safetyBackup },
        });
        return result;
      } catch (err) {
        await logSuperAdminAction({
          adminId: payload.adminId,
          adminEmail: payload.adminEmail,
          action: 'restore.failed',
          targetType: 'backup',
          targetId: payload.backupId,
          metadata: { via: 'backup-job', error: err instanceof Error ? err.message : String(err) },
        });
        throw err;
      }
    }

    if (payload.kind === 'restore') {
      const { CriticalDataCapture } = await import('@/lib/critical-data-capture');
      const result = await new CriticalDataCapture().restoreFromBackup(payload.backupId);
      // A zero-row INSERT is a failed restore, not a completed one: record the
      // real outcome, and report it as the job result rather than throwing, so
      // the console can show the restore's own message.
      await logSuperAdminAction({
        adminId: payload.adminId,
        adminEmail: payload.adminEmail,
        action: result.success ? 'restore.executed' : 'restore.failed',
        metadata: { backupId: payload.backupId, via: 'backup-job', success: result.success, message: result.message },
      });
      return { kind: 'restore', success: result.success, message: result.message };
    }

    let backup: Awaited<ReturnType<typeof createBackup>>;
    try {
      backup = await createBackup({ backupType: payload.backupType, initiatedBy: payload.adminId, initiatedAuto: false });
    } catch (err) {
      await logSuperAdminAction({
        adminId: payload.adminId,
        adminEmail: payload.adminEmail,
        action: 'backup.failed',
        metadata: { backupType: payload.backupType, tenantId: payload.tenantId, error: err instanceof Error ? err.message : String(err) },
      });
      throw err;
    }

    if (payload.tenantId) {
      await db
        .update(backupRecords)
        .set({ metadata: { ...((backup as { metadata?: Record<string, unknown> }).metadata || {}), tenant_id: payload.tenantId } })
        .where(eq(backupRecords.id, backup.id));
    }

    await logSuperAdminAction({
      adminId: payload.adminId,
      adminEmail: payload.adminEmail,
      action: 'backup.created',
      metadata: { backupType: payload.backupType, tenantId: payload.tenantId, backupId: backup.id },
    });

    return { kind: 'create', backupId: backup.id, filename: backup.filename, sizeBytes: backup.sizeBytes };
  });
}
