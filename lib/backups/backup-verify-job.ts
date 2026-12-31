/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Restore verification of the latest backup (`POST /api/cron/backup-verify`),
 * run by the backup worker (lib/backups/backup-job.ts, kind `verify`).
 *
 * #5307: the route used to download, decrypt and pg_restore the artefact
 * inside the web request, so a large restore held a web slot for minutes and
 * the scheduler's 120 s timeout reported a failure for a run that kept going.
 * The route now only enqueues; this module is the old route body, returning
 * the status and body the route used to answer with as the job outcome.
 */
import { db } from '@/drizzle/db';
import { backupRecords } from '@/drizzle/schema';
import { desc, eq } from 'drizzle-orm';
import { withSecurityContext } from '@/lib/db/rls';
import { logError } from '@/lib/errors-server';
import { createPgPool } from '@/lib/db/pool';
import { pgLibpqEnv } from '@/lib/backups/backup-service';
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { createReadStream, existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { alertSuperAdmin } from '@/lib/email/service';
import { apiFail } from '@/lib/api/api-envelope';
import { recordFailure, resolveVerifyAlerts } from '@/lib/backups/verify-alerts';

export type BackupVerifyOutcome = {
  ok: boolean;
  /** The HTTP status the route used to answer with: 200 on a pass, 500 otherwise. */
  status: number;
  body: Record<string, unknown>;
};

/**
 * POST /api/cron/backup-verify
 *
 * Scheduled after each nightly backup (or weekly — cadence is the scheduler's
 * concern). Proves that the most recent backup is:
 *
 *   1. LOCATABLE — the artefact file/object actually exists.
 *   2. INTACT    — its sha256 matches the digest recorded at creation time.
 *   3. RESTORABLE — pg_restore into a scratch database succeeds.
 *   4. USEFUL    — the restored database contains a non-zero number of tables
 *      and, for a full backup, non-zero rows in a known table.
 *
 * Results are persisted in backup_records.last_verified_at / verified_ok so
 * the health endpoint and dashboard can report DR readiness.
 *
 * On failure, an alert is created and the super-admin is emailed — because a
 * backup that cannot restore is not a backup.
 *
 * THIS IS THE MISSING PIECE: the backup existed, the health check confirmed it
 * was recent, but nothing ever proved it could actually be used. An untested
 * backup is a guess; this makes it evidence.
 */

function checksumFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function run(cmd: string, args: string[], env?: Record<string, string>): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stderr: stderr.slice(0, 2000) }));
  });
}

const MAX_VERIFY_SIZE_BYTES = 500 * 1024 * 1024; // 500 MB safety limit

async function fetchFromS3(storagePath: string, destDir: string): Promise<string> {
  const { getS3Config } = await import('@/lib/storage/s3-config');
  const cfg = getS3Config();
  if (!cfg.configured || !cfg.backupBucket) {
    throw new Error('Backup is stored off-site but S3/MinIO is not configured');
  }
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  const { createS3Client } = await import('@/lib/storage/s3-client');
  // #3387: addressing is resolved once, in lib/storage/s3-client — this path used
  // to pick virtual-host by accident and a path-style gateway answers nothing at
  // bucket.host. Six lines here: the pre-prod register cites this file by line.
  const client = await createS3Client(cfg);
  const res = await client.send(
    new GetObjectCommand({ Bucket: cfg.backupBucket, Key: storagePath })
  );
  if (!res.Body) throw new Error(`Empty body for ${storagePath}`);
  const stream = res.Body as import('stream').Readable;
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_VERIFY_SIZE_BYTES) {
      throw new Error(
        `Backup file exceeded ${MAX_VERIFY_SIZE_BYTES / (1024 * 1024)} MB limit during verify download. Aborting.`
      );
    }
    chunks.push(Buffer.from(chunk));
  }
  const dest = path.join(destDir, path.basename(storagePath));
  const { writeFile } = await import('fs/promises');
  await writeFile(dest, Buffer.concat(chunks));
  return dest;
}

/**
 * One verification run. Never throws: every failure is recorded (alert row,
 * log, and for a failed restore a super-admin email) and returned as a
 * non-ok outcome.
 */
export async function runBackupVerify(): Promise<BackupVerifyOutcome> {
  // The restore has to create a scratch database and load a dump that was taken
  // outside RLS, so it runs with the same privileged connection as the dump
  // (BACKUP_DATABASE_URL) and falls back to the app URL only when unset. The app
  // role here has no CREATEDB, which is why verification can never pass without
  // that setting — see PP-014/PP-015 in docs/infra/PREPROD-ISSUE-REGISTER.md.
  const databaseUrl = process.env.BACKUP_DATABASE_URL || process.env.DATABASE_URL;
  if (!databaseUrl) {
    // Nobody reads a job's body, so the refusal is recorded where an operator looks.
    await recordFailure('verify_error', 'backup-verify aborted: neither BACKUP_DATABASE_URL nor DATABASE_URL is configured in the worker');
    return { ok: false, status: 500, body: { ...apiFail('DATABASE_URL_NOT_CONFIGURED', 'DATABASE_URL not configured'), cause: 'config_missing' } };
  }

  const failures: string[] = [];
  let workDir: string | null = null;
  let scratchDb: string | null = null;
  // SSL: match the shared pgSslConfig() TLS policy (on by default, verified in
  // production) so the backup-verify path never transits the DB in plaintext.
  const mainPool = createPgPool({ connectionString: databaseUrl, max: 1 });

  try {
    // Find the most recent completed backup.
    const [backup] = await db
      .select({
        id: backupRecords.id,
        backupType: backupRecords.backupType,
        storagePath: backupRecords.storagePath,
        storageType: backupRecords.storageType,
        checksum: backupRecords.checksum,
        completedAt: backupRecords.completedAt,
      })
      .from(backupRecords)
      .where(eq(backupRecords.status, 'completed'))
      .orderBy(desc(backupRecords.completedAt))
      .limit(1);

    if (!backup) {
      // Nothing to verify is not the same alarm as a corrupt backup, so this
      // used to say "the platform backup job has never produced an artefact".
      // That was false on the live host: backup_records held 4 rows, every one
      // status='failed' with a precise error (pg_dump role lacks BYPASSRLS →
      // PP-014/PP-015). "Never produced an artefact" sent the operator looking
      // for a scheduler that was in fact running and failing loudly. Look up
      // the most recent attempt whatever its status and name *its* error —
      // the real reason there is nothing to restore. Keep the 5xx
      // (run-cron.sh only pages on a non-2xx).
      const [lastAttempt] = await db
        .select({
          backupType: backupRecords.backupType,
          status: backupRecords.status,
          errorMessage: backupRecords.errorMessage,
          createdAt: backupRecords.createdAt,
        })
        .from(backupRecords)
        .orderBy(desc(backupRecords.createdAt))
        .limit(1);

      const reason = !lastAttempt
        ? 'No backup records at all: the platform backup job has never written to backup_records, so restore verification has nothing to check.'
        : 'No completed backup in backup_records. Most recent attempt ' +
          `(${lastAttempt.backupType}, ${lastAttempt.createdAt?.toISOString() ?? 'unknown time'}) ended as "${lastAttempt.status}"` +
          (lastAttempt.errorMessage ? `: ${lastAttempt.errorMessage}` : '.');

      await recordFailure('no_backup_to_verify', reason);
      return {
        ok: false,
        status: 500,
        body: {
          ok: false,
          cause: 'no_backup_to_verify',
          ...(lastAttempt ? { last_attempt: { status: lastAttempt.status, at: lastAttempt.createdAt } } : {}),
          failures: [reason],
        },
      };
    }
    if (!backup.storagePath) {
      failures.push('Backup record has no storage_path — artefact is unlocatable');
      throw new Error('no path');
    }

    workDir = mkdtempSync(path.join(tmpdir(), 'nucrm-bkv-'));

    // ── 1. Locate ────────────────────────────────────────────────────────────
    let localFile: string;
    if (backup.storageType === 'local') {
      if (!existsSync(backup.storagePath)) {
        failures.push(
          `Local-only backup file missing at ${backup.storagePath}. ` +
          'It does not survive a container restart.'
        );
        throw new Error('file missing');
      }
      localFile = backup.storagePath;
    } else {
      localFile = await fetchFromS3(backup.storagePath, workDir);
    }

    // ── 2. Integrity ─────────────────────────────────────────────────────────
    const actual = await checksumFile(localFile);
    if (backup.checksum && backup.checksum.toLowerCase() !== actual.toLowerCase()) {
      failures.push(
        `Checksum mismatch: recorded ${backup.checksum}, actual ${actual}. ` +
        'Artefact is corrupt or truncated.'
      );
      // Don't throw yet — record the integrity failure and try restoring anyway
      // so both signals land in the alert.
    }

    // ── 2b. Decrypt if encrypted ─────────────────────────────────────────────
    // #866 added AES-256-GCM encryption; encrypted artefacts carry a .enc
    // extension. pg_restore/psql need plaintext, so decrypt before step 3.
    //
    // Ordering matters, and it has to be *after* the checksum above. The
    // checksum in backup_records is computed over the encrypted artefact —
    // backup-service.ts encrypts at L121 and checksums the result at L129 —
    // so hashing the decrypted file would compare a plaintext digest against a
    // ciphertext digest and report every encrypted backup as corrupt. That would
    // be a false alarm from the very job meant to detect real corruption.
    if (localFile.endsWith('.enc')) {
      const { decryptBackupFile, isEncryptionEnabled } = await import('@/lib/backups/encrypt');
      if (!isEncryptionEnabled()) {
        failures.push(
          'Backup is encrypted (.enc) but BACKUP_ENCRYPTION_KEY is not configured. ' +
          'Cannot verify — the key is required to decrypt before restore.'
        );
        throw new Error('encryption key missing');
      }
      const decryptedPath = localFile.replace(/\.enc$/, '');
      await decryptBackupFile(localFile, decryptedPath);
      localFile = decryptedPath;
    }

    // ── 3. Restore into scratch database ─────────────────────────────────────
    scratchDb = `nucrm_verify_${Date.now()}`;
    if (!/^[a-z0-9_]+$/.test(scratchDb)) {
      throw new Error(`Unsafe scratch database name: ${scratchDb}`);
    }
    const scratchUrl = new URL(databaseUrl);
    scratchUrl.pathname = `/${scratchDb}`;

    await mainPool.query(`CREATE DATABASE "${scratchDb}"`);

    // Credentials go to the child via libpq PG* vars, not as a positional URL —
    // a command-line argument is readable by any local process through
    // `ps aux` / /proc/<pid>/cmdline. Same treatment pg_dump gets in
    // lib/backups/backup-service.ts.
    const restoreEnv = pgLibpqEnv(scratchUrl.toString());
    const isPlainSql = backup.backupType === 'selective' || localFile.endsWith('.sql');
    const restore = isPlainSql
      ? await run('psql', ['-v', 'ON_ERROR_STOP=1', '-f', localFile], restoreEnv)
      : await run('pg_restore', ['--no-owner', '--no-acl', localFile], restoreEnv);

    if (restore.code !== 0) {
      failures.push(`Restore failed (exit ${restore.code}): ${restore.stderr.slice(0, 500)}`);
    }

    // ── 4. Validate content ──────────────────────────────────────────────────
    const scratchPool = createPgPool({ connectionString: scratchUrl.toString(), max: 1 });
    try {
      const tables = await scratchPool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
      );
      const tableCount = parseInt(tables.rows[0]?.count ?? '0', 10);
      if (tableCount === 0) {
        failures.push('Restored database contains zero tables');
      }

      if (backup.backupType !== 'schema' && tableCount > 0) {
        const tenants = await scratchPool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM tenants`
        ).catch((err: unknown) => {
          void logError({ error: err, context: 'backup-verify:query-tenants', level: 'warning' });
          return null;
        });
        if (tenants && parseInt(tenants.rows[0]?.count ?? '0', 10) === 0) {
          failures.push('Restored database has zero tenants — backup may be schema-only despite being marked full');
        }
      }
    } finally {
      await scratchPool.end();
    }

    // ── Persist result ───────────────────────────────────────────────────────
    // Both writes need the super-admin GUC (see recordFailure) — on the bare handle
    // the UPDATE threw 42501, so a verification that had run to completion still
    // reported nothing and backup_records.last_verified_at never moved.
    const verifiedOk = failures.length === 0;
    await withSecurityContext((tx) => tx
      .update(backupRecords)
      .set({
        lastVerifiedAt: new Date(),
        verifiedOk,
        verifyError: verifiedOk ? null : failures.join('; '),
        updatedAt: new Date(),
      })
      .where(eq(backupRecords.id, backup.id)));

    if (!verifiedOk) {
      // Through recordFailure rather than a bare insert, so a verification that
      // fails every night for a month stays one open incident, not thirty (#2600).
      await recordFailure('verify_failed', failures.join(' | '));
      // #3408: alertSuperAdmin cannot reject (sendEmail resolves {success:false}),
      // so the .catch() this call used to end with was a handler for a throw that
      // never happens. Read the result instead — an undelivered CRITICAL alert is
      // itself an incident.
      const alerted = await alertSuperAdmin(
        'CRITICAL: Backup verification FAILED',
        `Backup ${backup.id} (${backup.backupType}, ${backup.completedAt?.toISOString()}) failed verification:\n\n` +
        failures.map((f) => `  - ${f}`).join('\n') +
        '\n\nAn unrestorable backup is not a backup. Investigate immediately.'
      );
      if (!alerted.success) {
        await logError({
          error: new Error(`Verification alert not delivered: ${alerted.error ?? 'provider failure'}`),
          context: 'backup-verify:alert-resolve-best-effort',
        });
      }
    } else {
      // A passing restore is the evidence that closes the alert trail.
      await resolveVerifyAlerts();
    }

    // A failed verification answers 5xx, in the same shape as the
    // `no_backup_to_verify` branch above (#2600). Until now a corrupt or
    // unrestorable artefact — the worst result this job can produce — returned
    // HTTP 200 with `ok: false` in the body, and both schedulers read status
    // only: `deploy/cron/run-cron.sh` prints CRON FAILED on a non-2xx, and
    // `scripts/cron-scheduler.ts` logs `res.ok`. So a nightly restore failure was
    // greener than a nightly "there is nothing to restore". `ok:false` in a 200
    // is the exact mask #2539 removed from the lock refusals.
    return {
      ok: verifiedOk,
      status: verifiedOk ? 200 : 500,
      body: {
        ok: verifiedOk,
        ...(verifiedOk ? {} : { cause: 'verify_failed' }),
        backup_id: backup.id,
        backup_type: backup.backupType,
        completed_at: backup.completedAt,
        checksum_match: !backup.checksum || backup.checksum.toLowerCase() === actual.toLowerCase(),
        ...(failures.length > 0 ? { failures } : {}),
      },
    };
  } catch (err) {
    if (failures.length > 0) {
      // We have specific diagnostics — return them even on a throw.
      await recordFailure('verify_failed', failures.join(' | '));
      const alerted = await alertSuperAdmin(
        'CRITICAL: Backup verification FAILED',
        failures.map((f) => `  - ${f}`).join('\n')
      );
      if (!alerted.success) {
        await logError({
          error: new Error(`Verification alert not delivered: ${alerted.error ?? 'provider failure'}`),
          context: 'backup-verify:alert-fail',
        });
      }
      return { ok: false, status: 500, body: { ok: false, failures } };
    }
    // An unexpected throw here used to leave no trace beyond the 500 that
    // run-cron.sh throws away. The common one is the scratch database: the app
    // role has no CREATEDB on a managed Postgres, so `CREATE DATABASE` fails
    // before any artefact is examined and the operator cannot tell that apart
    // from a corrupt backup.
    const aborted = `backup-verify aborted: ${err instanceof Error ? err.message : String(err)}`;
    await recordFailure('verify_error', aborted);
    return { ok: false, status: 500, body: { ok: false, cause: 'verify_error', error: aborted } };
  } finally {
    // Always clean up the scratch database.
    if (scratchDb) {
      await mainPool.query(`DROP DATABASE IF EXISTS "${scratchDb}" WITH (FORCE)`).catch(async (forceErr: unknown) => {
        void logError({ error: forceErr, context: 'backup-verify:drop-force-fallback', level: 'warning' });
        await mainPool.query(`DROP DATABASE IF EXISTS "${scratchDb}"`).catch((err) => logError({ error: err, context: 'backup-verify:scratch-cleanup' }));
      });
    }
    if (workDir) rmSync(workDir, { recursive: true, force: true });
    await mainPool.end();
  }
}

