import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

/**
 * Database audit H1: `POST /api/cron/backup` ran pg_dump inside the web
 * request (the scheduler gives it 120 s, pg_dump may take 600 s) and uploaded
 * the dump in plaintext. The route now enqueues a `scheduled` job on the backup
 * queue; lib/backups/scheduled-backup.ts encrypts with the shared helper and
 * refuses a production run without BACKUP_ENCRYPTION_KEY.
 */

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  writes: [] as { table: string; values: Row }[],
  updates: [] as Row[],
  alerts: [] as string[],
  uploads: [] as { localPath: string; filename: string; checksum: string; head: string }[],
  dumps: 0,
  heartbeat: { workers: { backup: true } } as unknown,
  enqueue: vi.fn(),
}));

vi.mock('@/lib/auth/cron', () => ({ verifyCronSecret: vi.fn(async () => true) }));
vi.mock('@/lib/cron/cron-lock', () => ({ refuseIfCronLockHeld: vi.fn(async () => null), instrumentCronRun: (_j: string, fn: unknown) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => {}) }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/email/service', () => ({
  alertSuperAdmin: vi.fn(async (subject: string) => { h.alerts.push(subject); return { success: true }; }),
}));
vi.mock('@/lib/queue/index', () => ({
  getWorkerHeartbeat: async () => h.heartbeat,
  enqueueJob: (...a: unknown[]) => h.enqueue(...a),
}));
vi.mock('@/lib/db/rls', async () => {
  const { getTableName } = await import('drizzle-orm');
  const nameOf = (t: unknown) => { try { return getTableName(t as Parameters<typeof getTableName>[0]); } catch { return 'unknown'; } };
  return {
    withSecurityContext: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      insert: (table: unknown) => ({
        values: (values: Row) => {
          h.writes.push({ table: nameOf(table), values });
          const p = Promise.resolve([{ id: 'nightly-1' }]);
          return { returning: () => p, then: (a: never, b: never) => p.then(a, b) };
        },
      }),
      update: () => ({ set: (patch: Row) => ({ where: async () => { h.updates.push(patch); } }) }),
    }),
  };
});
vi.mock('@/lib/backups/backup-service', () => ({
  BackupConfigurationError: class BackupConfigurationError extends Error { readonly statusCode = 503; },
  getPgDumpVersion: async () => 'pg_dump (PostgreSQL) 16',
  runPgDump: async (_type: string, out: string) => { h.dumps++; writeFileSync(out, 'PGDMP plaintext rows'); },
}));
vi.mock('@/lib/storage/s3-config', () => ({ isS3Configured: () => true, describeS3ConfigGap: () => '' }));
vi.mock('@/lib/backups/offsite', () => ({
  uploadBackupArtifact: async (a: { localPath: string; filename: string; checksum: string }) => {
    h.uploads.push({ ...a, head: readFileSync(a.localPath).subarray(0, 5).toString() });
    return { storagePath: `backups/${a.filename}`, storageType: 's3' };
  },
  purgeExpiredBackups: async () => ({ deleted: 0, bucket: 'b' }),
  resolveRetentionDays: () => 30,
}));

const KEY = 'k'.repeat(48);
let dir: string;

beforeEach(() => {
  vi.resetModules();
  h.writes = []; h.updates = []; h.alerts = []; h.uploads = []; h.dumps = 0;
  h.heartbeat = { workers: { backup: true } };
  h.enqueue.mockReset().mockResolvedValue('job-7');
  dir = mkdtempSync(path.join(tmpdir(), 'nightly-'));
  vi.stubEnv('BACKUP_LOCAL_DIR', dir);
  vi.stubEnv('BACKUP_ENCRYPTION_KEY', KEY);
  vi.stubEnv('BACKUP_ENCRYPTION_KEY_PREV', '');
});
afterEach(() => vi.unstubAllEnvs());

const post = async () => {
  const { POST } = await import('@/app/api/cron/backup/route');
  return POST(new Request('http://localhost/api/cron/backup?type=full', { method: 'POST' }) as unknown as import('next/server').NextRequest);
};

describe('POST /api/cron/backup only enqueues', () => {
  it('queues a scheduled job on the backup queue, never retried, and answers 202', async () => {
    const res = await post();
    expect(res.status).toBe(202);
    expect(h.enqueue).toHaveBeenCalledWith('backup', { kind: 'scheduled', backupType: 'full' }, { attempts: 1 });
    expect(h.dumps).toBe(0);
    await expect(res.json()).resolves.toMatchObject({ ok: true, queued: true, jobId: 'job-7' });
  });

  it('reports a missing worker as a failed backup (error_logs + alert), not a silent 202', async () => {
    h.heartbeat = { workers: { backup: false } };
    const res = await post();
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({ code: 'BACKUP_WORKER_UNAVAILABLE' });
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.writes.filter((w) => w.table === 'error_logs').map((w) => w.values.code)).toEqual(['BACKUP_WORKER_UNAVAILABLE']);
    expect(h.alerts.some((s) => s.includes('BACKUP_WORKER_UNAVAILABLE'))).toBe(true);
  });

  it('keeps pg_dump out of the route source', () => {
    const src = readFileSync('app/api/cron/backup/route.ts', 'utf8');
    expect(src).not.toMatch(/runPgDump|uploadBackupArtifact/);
  });
});

describe('runScheduledBackup encrypts the nightly dump', () => {
  it('encrypts before hashing and uploading, and records the .enc artefact', async () => {
    const { runScheduledBackup } = await import('@/lib/backups/scheduled-backup');
    const outcome = await runScheduledBackup('full');
    expect(outcome.ok).toBe(true);

    const upload = h.uploads[0]!;
    expect(upload.filename).toMatch(/^nucrm_full_.*\.dump\.enc$/);
    expect(upload.localPath.endsWith('.enc')).toBe(true);
    expect(upload.head).not.toBe('PGDMP'); // ciphertext, not a pg_dump archive
    const completed = h.updates.find((u) => u.status === 'completed')!;
    expect(completed.storagePath).toBe(`backups/${upload.filename}`);
    expect(completed.checksum).toBe(upload.checksum);
    expect(completed.metadata).toMatchObject({ encrypted: true });
    expect(readdirSync(dir)).toEqual([]); // no plaintext left behind
  });

  it('the encrypted artefact decrypts back to the dump with the shared helper', async () => {
    const offsite = await import('@/lib/backups/offsite');
    let sealed = '';
    vi.spyOn(offsite, 'uploadBackupArtifact').mockImplementationOnce(async (a) => {
      sealed = path.join(dir, 'kept.enc');
      writeFileSync(sealed, readFileSync(a.localPath));
      return { storagePath: 'x', storageType: 's3' } as Awaited<ReturnType<typeof offsite.uploadBackupArtifact>>;
    });
    const { runScheduledBackup } = await import('@/lib/backups/scheduled-backup');
    await runScheduledBackup('full');
    const { decryptBackupFile } = await import('@/lib/backups/encrypt');
    const out = path.join(dir, 'plain.dump');
    await decryptBackupFile(sealed, out);
    expect(readFileSync(out, 'utf8')).toBe('PGDMP plaintext rows');
    expect(createHash('sha256').update(readFileSync(sealed)).digest('hex')).toBe(h.updates.find((u) => u.status === 'completed')!.checksum);
  });

  it('refuses a production run without BACKUP_ENCRYPTION_KEY before dumping, and reports it', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BACKUP_ENCRYPTION_KEY', '');
    const { runScheduledBackup } = await import('@/lib/backups/scheduled-backup');
    const outcome = await runScheduledBackup('full');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.classified.code).toBe('BACKUP_CONFIG_REFUSED');
    expect(outcome.classified.message).toMatch(/BACKUP_ENCRYPTION_KEY/);
    expect(h.dumps).toBe(0);
    expect(h.uploads).toEqual([]);
    expect(h.updates.map((u) => u.status)).toEqual(['failed']);
    expect(h.alerts.some((s) => s.includes('BACKUP_CONFIG_REFUSED'))).toBe(true);
  });

  it('outside production a missing key keeps encryption opt-in, like createBackup', async () => {
    vi.stubEnv('BACKUP_ENCRYPTION_KEY', '');
    const { runScheduledBackup } = await import('@/lib/backups/scheduled-backup');
    const outcome = await runScheduledBackup('full');
    expect(outcome.ok).toBe(true);
    expect(h.uploads[0]!.filename.endsWith('.dump')).toBe(true);
    expect(h.updates.find((u) => u.status === 'completed')!.metadata).toMatchObject({ encrypted: false });
  });

  it('deletes the plaintext dump when encryption fails', async () => {
    const enc = await import('@/lib/backups/encrypt');
    vi.spyOn(enc, 'encryptBackupFile').mockRejectedValueOnce(new Error('disk full'));
    const { runScheduledBackup } = await import('@/lib/backups/scheduled-backup');
    const outcome = await runScheduledBackup('full');
    expect(outcome.ok).toBe(false);
    expect(existsSync(dir) && readdirSync(dir)).toEqual([]);
    expect(h.updates.map((u) => u.status)).toEqual(['failed']);
  });
});

describe('runBackupJob kind scheduled', () => {
  it('fails the job with the classified code when the run failed', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BACKUP_ENCRYPTION_KEY', '');
    const { runBackupJob } = await import('@/lib/backups/backup-job');
    await expect(runBackupJob({ kind: 'scheduled', backupType: 'full' })).rejects.toThrow(/^BACKUP_CONFIG_REFUSED: /);
  });

  it('returns the run summary on success', async () => {
    const { runBackupJob } = await import('@/lib/backups/backup-job');
    await expect(runBackupJob({ kind: 'scheduled', backupType: 'full' })).resolves.toMatchObject({ kind: 'scheduled', encrypted: true, offsite: true });
  });
});
