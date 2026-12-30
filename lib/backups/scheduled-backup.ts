/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The nightly full-database backup (`POST /api/cron/backup`), run by the backup
 * worker (lib/backups/backup-job.ts, kind `scheduled`).
 *
 * Database audit H1: the route used to run pg_dump inline in the web request.
 * The scheduler gives the request 120 s while pg_dump is allowed 600 s, so the
 * dump kept running in the web process after the scheduler had given up, and
 * the artefact went off-site in plaintext: this path never called the
 * encryption helper that createBackup uses. The route now only enqueues; this
 * module is the old route body plus encryption.
 *
 * Encryption follows createBackup: when BACKUP_ENCRYPTION_KEY is set the dump
 * is sealed with encryptBackupFile and the checksum is taken over the `.enc`
 * artefact. In production a missing key fails the run (recorded, logged and
 * emailed through reportBackupFailure) instead of shipping plaintext.
 */
import { and, eq } from 'drizzle-orm';
import { backupRecords, backupAlerts, errorLogs } from '@/drizzle/schema';
import { withSecurityContext } from '@/lib/db/rls';
import { alertSuperAdmin } from '@/lib/email/service';
import { logError } from '@/lib/errors-server';
import { logger } from '@/lib/logger';
import { isS3Configured, describeS3ConfigGap } from '@/lib/storage/s3-config';
import { ensureDir, deleteFile, getFileStats } from './runtime-fs';
import { BackupConfigurationError, getPgDumpVersion, runPgDump } from './backup-service';
import { checksumFile, CHECKSUM_ALGORITHM } from './integrity';
import { encryptBackupFile, isEncryptionEnabled } from './encrypt';
import { uploadBackupArtifact, purgeExpiredBackups, resolveRetentionDays } from './offsite';
import { classifyBackupError, backupFailure, BACKUP_ERROR_CODES, type ClassifiedBackupError } from './backup-error';
import { resolveBackupDir } from './paths';

export type ScheduledBackupType = 'full' | 'schema' | 'selective';

export type ScheduledBackupOutcome =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; classified: ClassifiedBackupError };

/**
 * Refuse a plaintext dump in production. Outside production encryption stays
 * opt-in, as it is for createBackup, so local and CI runs need no key.
 */
export function assertBackupEncryptionConfigured(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV === 'production' && !isEncryptionEnabled()) {
    throw new BackupConfigurationError(
      'Backup refused: BACKUP_ENCRYPTION_KEY is not set, and production backups are never written or uploaded in plaintext. ' +
      'Set BACKUP_ENCRYPTION_KEY (at least 32 random characters) and re-run the backup.',
    );
  }
}

/**
 * The failure path of this job, in one place.
 *
 * It used to live inline in the `catch` at the bottom of POST, while the
 * `backup_records` INSERT ran *above* that `try`. So the one failure that proves
 * the nightly is broken — the write that would have recorded it — produced no log
 * line, no `error_logs` row, no email and no row: only the 33-byte body #3275 saw
 * in the access log. `error_logs.code` also carried the one literal 'BACKUP_FAILED'
 * for every cause; it now carries the cause, in the same code the answer uses.
 */
export async function reportBackupFailure(
  err: unknown,
  opts: { filename: string; backupId?: string; durationMs: number; as?: ClassifiedBackupError },
): Promise<ClassifiedBackupError> {
  const classified = opts.as ?? classifyBackupError(err);
  const detail = err instanceof Error ? (err.message ?? String(err)) : String(err);
  const stack = err instanceof Error ? err.stack : undefined;

  void logError({ error: err, context: 'cron/backup FAILED', metadata: { code: classified.code } });

  try {
    await withSecurityContext(async (tx) => {
      if (opts.backupId) {
        await tx.update(backupRecords)
          .set({
            status: 'failed',
            errorMessage: detail.slice(0, 500),
            durationMs: opts.durationMs
          })
          // #3407: a failed run may only move a row that is still running —
          // never overwrite a completed backup from another run.
          .where(and(eq(backupRecords.id, opts.backupId), eq(backupRecords.status, 'running')));
      }

      await tx.insert(errorLogs).values({
        level: 'fatal',
        code: classified.code,
        message: `Automated backup failed (${opts.filename}): ${detail}`,
        stack: stack?.slice(0, 2000)
      });
    });
  } catch (reportErr) {
    // When the write that failed *is* the backup_records INSERT, the report cannot
    // ride on the same write. Log the second failure and let the email below stand alone.
    void logError({ error: reportErr, context: 'cron/backup: failure not recorded', level: 'warning' });
  }

  const failedAlerted = await alertSuperAdmin(
    `CRITICAL: Automated Database Backup FAILED (${classified.code})`,
    `Time: ${new Date().toISOString()}\nCode: ${classified.code}\nFile: ${opts.filename}\n` +
    `What to do: ${classified.message}\n\nServer detail: ${detail.slice(0, 500)}\n\n` +
    'Manual backup required immediately:\n1. Check database connection\n2. Check disk space\n3. Run backup manually from superadmin console'
  );
  if (!failedAlerted.success) {
    await logError({
      error: new Error(`Backup-failure alert not delivered: ${failedAlerted.error ?? 'provider failure'}`),
      context: 'cron/backup async side-effect',
    });
  }

  return classified;
}

/** Runs pg_dump, encrypts, uploads to S3/R2 or keeps local, and records the outcome. */
export async function runScheduledBackup(backupType: ScheduledBackupType): Promise<ScheduledBackupOutcome> {
  const t0 = Date.now();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  // Use correct extension for format: .dump for custom, .sql for INSERT format
  const extension = backupType === 'selective' ? '.sql' : '.dump';
  const filename = `nucrm_${backupType}_${timestamp}${extension}`;
  const localDir = resolveBackupDir();
  const localPath = `${localDir}/${filename}`;

  // Create backup record
  //
  // backup_records has one FOR ALL policy whose USING clause is `is_super_admin`, and
  // Postgres reuses USING as WITH CHECK for an ALL-COMMANDS policy, so this INSERT is
  // refused with 42501 on the bare pool handle (lib/db/pool.ts normalises every checkout
  // to app.is_super_admin='false'). Same for the two write transactions below.
  let backup: { id: string } | undefined;
  try {
    [backup] = await withSecurityContext((tx) => tx.insert(backupRecords).values({
      backupType,
      status: 'running',
      initiatedAuto: true,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    }).returning({ id: backupRecords.id }));
  } catch (err) {
    return { ok: false, classified: await reportBackupFailure(err, { filename, durationMs: Date.now() - t0 }) };
  }

  if (!backup) {
    // No row back from INSERT ... RETURNING means the same thing as a refusal: this
    // run is not in backup_records, so nothing downstream can tell it happened. The
    // cause is known, so it does not go through the classifier.
    const refused = new Error(`backup_records INSERT returned no row for ${filename}`);
    const classified = await reportBackupFailure(refused, {
      filename,
      durationMs: Date.now() - t0,
      as: backupFailure(BACKUP_ERROR_CODES.RECORD_WRITE_FAILED),
    });
    return { ok: false, classified };
  }

  const backupId = backup.id;
  // True while an unencrypted dump sits on disk waiting for encryptBackupFile.
  let plaintextPending = false;

  try {
    // Before the dump: a production run without a key is refused, not dumped.
    assertBackupEncryptionConfigured();

    // Ensure local backup dir exists
    await ensureDir(localDir);

    // Run pg_dump with safe parameterized execution
    await runPgDump(backupType, localPath);

    // Encrypt before anything is measured, hashed or uploaded, so only the
    // ciphertext leaves this host (the plaintext is deleted by the helper).
    const encrypted = isEncryptionEnabled();
    plaintextPending = encrypted;
    const artefactPath = encrypted ? await encryptBackupFile(localPath) : localPath;
    plaintextPending = false;
    const artefactName = encrypted ? `${filename}.enc` : filename;

    const stats = await getFileStats(artefactPath);
    const sizeBytes = stats?.size || 0;

    // Digest the artefact as written, before anything moves or deletes it.
    const checksum = await checksumFile(artefactPath);

    let storagePath = artefactPath;
    let storageType = 'local';
    let offsiteError: string | null = null;
    const offsiteExpected = isS3Configured();

    if (offsiteExpected) {
      try {
        const uploaded = await uploadBackupArtifact({
          localPath: artefactPath,
          filename: artefactName,
          checksum,
          storageClass: 'STANDARD_IA',
        });
        storagePath = uploaded.storagePath;
        storageType = uploaded.storageType;

        // Only drop the local copy once the upload has succeeded.
        await deleteFile(artefactPath);

        // Retention purge reads and deletes from the same bucket; previously it
        // listed from S3_BUCKET and deleted from BACKUP_BUCKET.
        const retention = resolveRetentionDays();
        try {
          const purged = await purgeExpiredBackups(retention);
          if (purged.deleted > 0) {
            logger.info(`[backup] purged ${purged.deleted} expired object(s) from ${purged.bucket}`);
          }
        } catch (purgeErr) {
          // Retention is best-effort: a purge failure must not make a
          // successful backup look failed.
          await logError({ error: purgeErr, context: 'cron/backup:purgeExpiredBackups' });
        }
      } catch (uploadErr) {
        offsiteError = uploadErr instanceof Error ? uploadErr.message : String(uploadErr);
        void logError({ error: uploadErr, context: 'cron/backup S3 upload (kept local copy)', level: 'warning' });
        storageType = 'local';
        storagePath = artefactPath;
      }
    } else {
      offsiteError = describeS3ConfigGap();
      if (offsiteError) {
        void logError({ error: new Error(`[backup] Backup kept local only: ${offsiteError}`), context: 'cron/backup offsite failure', level: 'warning' });
      }
    }

    // Measured after the off-site upload so the recorded duration covers the
    // whole job, not just pg_dump.
    const durationMs = Date.now() - t0;

    // Mark completed and clear alerts atomically (transaction from #733),
    // carrying the checksum + off-site outcome from the backup hardening.
    await withSecurityContext(async (tx) => {
      await tx.update(backupRecords)
        .set({
          // Stays 'completed' even when the upload failed: the dump succeeded,
          // and /api/superadmin/restore only lists 'completed' rows, so a
          // separate status would hide the sole local copy from restore.
          status: 'completed',
          sizeBytes: sizeBytes,
          storagePath: storagePath,
          storageType: storageType,
          checksum,
          checksumAlgorithm: CHECKSUM_ALGORITHM,
          durationMs: durationMs,
          completedAt: new Date(),
          ...(offsiteError ? { errorMessage: offsiteError.slice(0, 500) } : {}),
          metadata: {
            pg_version: await getPgDumpVersion(),
            backup_type: backupType,
            encrypted,
            offsite: !offsiteError,
            ...(offsiteError ? { offsite_error: offsiteError.slice(0, 500) } : {}),
          }
        })
        // #3407: claim the from-state so a row already marked failed (e.g. by
        // a concurrent timeout report) is not overwritten with a success.
        .where(and(eq(backupRecords.id, backup.id), eq(backupRecords.status, 'running')));

      await tx.update(backupAlerts)
        .set({
          resolved: true,
          resolvedAt: new Date()
        })
        .where(and(
          eq(backupAlerts.alertType, 'no_backup'),
          eq(backupAlerts.resolved, false)
        ));
    });

    if (offsiteError && offsiteExpected) {
      // Off-site storage is configured but rejected the upload, so the only
      // copy is on an ephemeral host. Page an operator rather than logging and
      // reporting success.
      const offsiteAlerted = await alertSuperAdmin(
        'WARNING: Database backup did not reach off-site storage',
        `Backup ${artefactName} completed locally but could not be uploaded.\n\n` +
        `Error: ${offsiteError}\n\n` +
        `The only copy is at ${artefactPath} on the application host and will be ` +
        `lost if the container is replaced. Check S3/R2 credentials and re-run.`
      );
      if (!offsiteAlerted.success) {
        await logError({
          error: new Error(`Off-site alert not delivered: ${offsiteAlerted.error ?? 'provider failure'}`),
          context: 'cron/backup:offsiteAlert',
        });
      }
    }

    logger.info(
      `[backup] completed: ${artefactName} (${(sizeBytes / 1024 / 1024).toFixed(1)}MB, ` +
      `${durationMs}ms, storage=${storageType}, encrypted=${encrypted}, offsite=${!offsiteError})`
    );
    return {
      ok: true,
      body: {
        ok: !offsiteError,
        filename: artefactName,
        size_bytes: sizeBytes,
        duration_ms: durationMs,
        storage: storageType,
        checksum,
        checksum_algorithm: CHECKSUM_ALGORITHM,
        encrypted,
        offsite: !offsiteError,
        ...(offsiteError ? { offsite_error: offsiteError } : {}),
      },
    };

  } catch (err) {
    // A dump that should have been encrypted must not stay on disk in plaintext.
    if (plaintextPending) {
      await deleteFile(localPath).catch((cleanupErr) => logError({ error: cleanupErr, context: 'cron/backup: plaintext cleanup', level: 'warning' }));
    }
    return { ok: false, classified: await reportBackupFailure(err, { filename, backupId, durationMs: Date.now() - t0 }) };
  }
}
