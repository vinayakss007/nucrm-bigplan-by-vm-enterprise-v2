/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Full-database restore from a `backup_records` artefact, run by the backup
 * worker (lib/backups/backup-job.ts, kind `database-restore`).
 *
 * `POST /api/superadmin/restore` used to do this inline in the HTTP request:
 *  - as DATABASE_URL, the RLS-limited app role, so the DROPs failed and COPY
 *    into FORCE-RLS tables was refused;
 *  - with `pg_restore --clean` but without `--single-transaction`, so a failure
 *    or the 600 s kill left a half-dropped, half-restored database;
 *  - without checking the recorded checksum, without decrypting `.enc`
 *    artefacts (so encrypted backups could not be restored at all), and
 *    without a safety dump of the live data it was about to replace.
 *
 * Order here, each step a hard stop for the ones after it:
 *  1. only a completed `full` backup is accepted (a `schema` restore with
 *     --clean would replace every table with an empty one; `selective` is
 *     plain SQL that pg_restore cannot read);
 *  2. the restore role must be superuser, or BYPASSRLS and owner of every
 *     table, and must point at the same database as DATABASE_URL;
 *  3. the artefact's checksum must match the recorded one;
 *  4. `.enc` artefacts are decrypted with the backup key (current or previous);
 *  5. a full safety dump of the live database is taken with createBackup, so it
 *     is encrypted, checksummed and shipped off-site like any other backup;
 *  6. pg_restore runs with --single-transaction --exit-on-error: any error,
 *     timeout or kill rolls the whole restore back and the live data stays.
 */
import { and, eq } from 'drizzle-orm';
import { spawn } from 'child_process';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { db } from '@/drizzle/db';
import type { DatabaseRestoreResult } from '@/lib/backups/backup-job-contract';
import { backupRecords } from '@/drizzle/schema';
import { createPgPool } from '@/lib/db/pool';
import { getS3Config } from '@/lib/storage/s3-config';
import { downloadFromS3, checkFileExists } from '@/lib/restore/runtime-fs';
import { logger } from '@/lib/logger';
import { BackupConfigurationError, createBackup, pgLibpqEnv, type BackupResult } from './backup-service';
import { verifyFileChecksum } from './integrity';
import { decryptBackupFile } from './encrypt';
import { resolveBackupDir } from './paths';

/** A restore can take far longer than a request; the worker allows an hour. */
export const PG_RESTORE_TIMEOUT_MS = 60 * 60 * 1000;

/** The backup exists but must not be restored over the live database. */
export class RestoreRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestoreRefusedError';
  }
}

export type { DatabaseRestoreResult };

const isPostgresUrl = (url: string | undefined): url is string =>
  !!url && (url.startsWith('postgresql://') || url.startsWith('postgres://'));

function databaseName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  } catch {
    return '';
  }
}

/**
 * The connection the restore writes through. RESTORE_DATABASE_URL names the
 * schema owner (or a superuser); BACKUP_DATABASE_URL is accepted as a fallback
 * for deployments that point it at such a role. DATABASE_URL never is: it is
 * the RLS-limited app role, which cannot drop or COPY into FORCE-RLS tables.
 */
export function resolveRestoreDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.RESTORE_DATABASE_URL || env.BACKUP_DATABASE_URL;
  if (!isPostgresUrl(url)) {
    throw new BackupConfigurationError(
      'Restore refused: set RESTORE_DATABASE_URL to a connection as the schema owner (or a superuser). ' +
      'DATABASE_URL is the RLS-limited app role and cannot replace the schema.',
    );
  }
  // The restore must replace the database the app is running on, not another
  // one the variable happens to point at.
  const appDb = isPostgresUrl(env.DATABASE_URL) ? databaseName(env.DATABASE_URL) : '';
  const restoreDb = databaseName(url);
  if (appDb && restoreDb !== appDb) {
    throw new BackupConfigurationError(
      `Restore refused: the restore connection targets database "${restoreDb}" but the app uses "${appDb}".`,
    );
  }
  return url;
}

/**
 * Refuse unless the role can actually carry out `pg_restore --clean`: every
 * DROP needs ownership, and COPY into a FORCE-RLS table needs BYPASSRLS. The
 * single transaction would roll a refusal back anyway; checking first avoids
 * taking a safety dump for a restore that cannot succeed.
 */
export async function assertRestoreRoleCanReplaceSchema(dbUrl: string): Promise<void> {
  const pool = createPgPool({ connectionString: dbUrl, max: 1, connectionTimeoutMillis: 10_000 });
  let row: { role: string; super: boolean; bypass: boolean; not_owned: number } | undefined;
  try {
    const result = await pool.query<{ role: string; super: boolean; bypass: boolean; not_owned: number }>(
      `select current_user::text as role, r.rolsuper as super, r.rolbypassrls as bypass,
              (select count(*)::int
                 from pg_class c
                 join pg_namespace n on n.oid = c.relnamespace
                where n.nspname in ('public', 'drizzle')
                  and c.relkind in ('r', 'p', 'v', 'm', 'S')
                  and not pg_has_role(current_user, c.relowner, 'USAGE')) as not_owned
         from pg_roles r
        where r.rolname = current_user`,
    );
    row = result.rows[0];
  } finally {
    await pool.end();
  }
  if (!row) throw new BackupConfigurationError('Restore refused: the restore role does not exist in pg_roles');
  if (row.super) return;
  if (!row.bypass) {
    throw new BackupConfigurationError(
      `Restore refused: role "${row.role}" is neither superuser nor BYPASSRLS, so COPY into the FORCE-RLS tenant tables would be rejected.`,
    );
  }
  if (row.not_owned > 0) {
    throw new BackupConfigurationError(
      `Restore refused: role "${row.role}" does not own ${row.not_owned} relation(s) in public/drizzle, so pg_restore --clean cannot drop them. ` +
      'Set RESTORE_DATABASE_URL to the schema owner (the OWNER_ROLE used by scripts/provision-app-role.sql).',
    );
  }
}

/** Arguments for the restore. Exported so the safety flags are pinned by a test. */
export function pgRestoreArgs(inputPath: string): string[] {
  return [
    '--no-owner',
    '--no-acl',
    '--clean',
    '--if-exists',
    // All-or-nothing: an error, a timeout or a kill rolls back every DROP too.
    '--single-transaction',
    '--exit-on-error',
    inputPath,
  ];
}

function runPgRestore(inputPath: string, dbUrl: string): Promise<void> {
  // Credentials go through libpq PG* variables, never the command line.
  const pgEnv = pgLibpqEnv(dbUrl);
  return new Promise((resolve, reject) => {
    const child = spawn('pg_restore', pgRestoreArgs(inputPath), {
      timeout: PG_RESTORE_TIMEOUT_MS,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, ...pgEnv },
    });
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data.toString(); if (stderr.length > 8192) stderr = stderr.slice(-8192); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`pg_restore failed (${signal ? `signal ${signal}` : `code ${code}`}); the transaction was rolled back and the live data is unchanged: ${stderr.slice(-500)}`));
    });
  });
}

/** A local artefact must live in the backup directory and have a plain name. */
function assertLocalBackupPath(p: string): string {
  const resolved = path.resolve(/*turbopackIgnore: true*/ p);
  const dir = path.resolve(/*turbopackIgnore: true*/ resolveBackupDir());
  if (!resolved.startsWith(dir + path.sep) || !/^[a-zA-Z0-9/._-]+$/.test(resolved)) {
    throw new RestoreRefusedError('Backup path is outside the backup directory');
  }
  return resolved;
}

/**
 * Put the backup row for the safety dump back after the restore. backup_records
 * is part of the dump, so restoring an older backup replaces the catalog and
 * the row createBackup wrote for the safety dump disappears with it.
 */
async function recordSafetyBackup(safety: BackupResult, restoredFrom: string): Promise<void> {
  try {
    await db.insert(backupRecords).values({
      id: safety.id,
      backupType: 'full',
      status: 'completed',
      sizeBytes: safety.sizeBytes,
      storagePath: safety.storagePath,
      storageType: safety.storageType,
      checksum: safety.checksum,
      checksumAlgorithm: safety.checksumAlgorithm,
      durationMs: safety.durationMs,
      initiatedAuto: true,
      completedAt: new Date(),
      metadata: { backup_type: 'full', pre_restore_safety_dump: true, restored_from: restoredFrom, offsite: safety.offsite },
    }).onConflictDoNothing();
  } catch (err) {
    // The artefact itself exists; only its catalog row is missing.
    logger.error('[database-restore] could not re-record the safety backup', {
      safetyBackupId: safety.id, storagePath: safety.storagePath, error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Restore the database from one completed full backup. Must run on a pinned
 * connection with the super-admin context set (runBackupJob does both): the
 * catalog read and createBackup's writes go through `db`.
 */
export async function restoreDatabaseFromBackup(opts: { backupId: string; adminId: string }): Promise<DatabaseRestoreResult> {
  const t0 = Date.now();
  const [backup] = await db
    .select()
    .from(backupRecords)
    .where(and(eq(backupRecords.id, opts.backupId), eq(backupRecords.status, 'completed')))
    .limit(1);
  if (!backup) throw new RestoreRefusedError('Backup not found or not completed');
  if (backup.backupType !== 'full') {
    throw new RestoreRefusedError(`Only full backups can be restored over the live database (this one is "${backup.backupType}")`);
  }
  if (!backup.storagePath) throw new RestoreRefusedError('Backup storage path is missing');

  const restoreUrl = resolveRestoreDatabaseUrl();
  await assertRestoreRoleCanReplaceSchema(restoreUrl);

  const workDir = await mkdtemp(path.join(tmpdir(), 'nucrm-restore-'));
  try {
    // 1. Fetch the artefact exactly as stored.
    let artefact: string;
    const downloaded = ['s3', 's3_r2'].includes(backup.storageType || '');
    if (downloaded) {
      const s3 = getS3Config();
      artefact = await downloadFromS3({ storagePath: backup.storagePath, id: backup.id }, {
        bucket: s3.backupBucket || '',
        region: s3.region,
        endpoint: s3.endpoint,
        credentials: s3.resolvedFrom.accessKeyId && s3.resolvedFrom.secretAccessKey ? s3.credentials : undefined,
      });
    } else {
      artefact = assertLocalBackupPath(backup.storagePath);
    }
    if (!(await checkFileExists(artefact))) throw new RestoreRefusedError(`Backup file not found: ${artefact}`);

    try {
      // 2. Integrity. The recorded digest is of the stored (encrypted) artefact.
      const check = await verifyFileChecksum(artefact, backup.checksum);
      if (!check.verified) throw new RestoreRefusedError(`Restore refused: ${check.reason}`);

      // 3. Decrypt into the private work dir.
      let restoreFile = artefact;
      if (backup.storagePath.endsWith('.enc')) {
        restoreFile = path.join(workDir, 'restore.dump');
        await decryptBackupFile(artefact, restoreFile);
      }

      // 4. Safety dump of what is about to be replaced. A failure stops here.
      const safety = await createBackup({ backupType: 'full', initiatedBy: opts.adminId, initiatedAuto: false });
      logger.info(`[database-restore] safety dump ${safety.filename} at ${safety.storagePath} before restoring ${backup.id}`);

      // 5. All-or-nothing restore.
      await runPgRestore(restoreFile, restoreUrl);

      await recordSafetyBackup(safety, backup.id);
      return {
        kind: 'database-restore',
        backupId: backup.id,
        durationMs: Date.now() - t0,
        safetyBackup: { id: safety.id, filename: safety.filename, storagePath: safety.storagePath, storageType: safety.storageType },
      };
    } finally {
      // The S3 download lands in os.tmpdir(), outside workDir. A local
      // artefact is the backup itself and is never removed.
      if (downloaded) await rm(artefact, { force: true });
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
