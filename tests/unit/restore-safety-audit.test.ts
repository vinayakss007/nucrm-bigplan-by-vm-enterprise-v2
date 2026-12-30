import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

/**
 * Database audit C3: the super-admin full restore used to run pg_restore
 * inline, as the RLS-limited app role, with --clean but no
 * --single-transaction, no checksum check, no decryption and no safety dump.
 * lib/backups/database-restore.ts (run by the backup worker) fixes all five;
 * these tests pin each guard and the order they run in.
 */

const h = vi.hoisted(() => ({
  order: [] as string[],
  rows: [] as Record<string, unknown>[],
  roleRow: { role: 'postgres', super: true, bypass: true, not_owned: 0 } as Record<string, unknown> | undefined,
  spawnArgs: [] as { cmd: string; args: string[]; env: Record<string, string> }[],
  spawnExit: 0,
  createBackup: vi.fn(),
  decrypt: vi.fn(),
  download: vi.fn(),
  inserted: [] as unknown[],
}));

vi.mock('@/drizzle/db', () => {
  const chain = { from: () => chain, where: () => chain, limit: async () => h.rows };
  return {
    db: {
      select: () => { h.order.push('catalog'); return chain; },
      insert: () => ({ values: (v: unknown) => { h.inserted.push(v); return { onConflictDoNothing: async () => undefined }; } }),
    },
  };
});
vi.mock('@/drizzle/schema', () => ({ backupRecords: { id: 'id', status: 'status' } }));
vi.mock('@/lib/db/pool', () => ({
  createPgPool: () => ({
    query: async () => { h.order.push('role-check'); return { rows: h.roleRow ? [h.roleRow] : [] }; },
    end: async () => undefined,
  }),
}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => {}) }));
vi.mock('@/lib/restore/runtime-fs', () => ({
  downloadFromS3: (...a: unknown[]) => { h.order.push('download'); return h.download(...a); },
  checkFileExists: async (p: string) => existsSync(p),
}));
vi.mock('@/lib/backups/encrypt', () => ({
  decryptBackupFile: async (src: string, dest: string) => { h.order.push('decrypt'); writeFileSync(dest, 'plain'); return h.decrypt(src, dest); },
}));
vi.mock('@/lib/backups/backup-service', () => ({
  BackupConfigurationError: class BackupConfigurationError extends Error { statusCode = 503; },
  createBackup: async (...a: unknown[]) => { h.order.push('safety-dump'); return h.createBackup(...a); },
  pgLibpqEnv: (url: string) => ({ PGDATABASE: new URL(url).pathname.slice(1), PGPASSWORD: new URL(url).password }),
}));
vi.mock('child_process', () => ({
  spawn: (cmd: string, args: string[], opts: { env: Record<string, string> }) => {
    h.order.push(cmd);
    h.spawnArgs.push({ cmd, args, env: opts.env });
    const child = new EventEmitter() as EventEmitter & { stderr: EventEmitter };
    child.stderr = new EventEmitter();
    setImmediate(() => child.emit('close', h.spawnExit, null));
    return child;
  },
}));

const mod = await import('@/lib/backups/database-restore');

let backupDir: string;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
function localBackup(name: string, content: string, extra: Record<string, unknown> = {}) {
  const p = path.join(backupDir, name);
  writeFileSync(p, content);
  h.rows = [{ id: 'b1', status: 'completed', backupType: 'full', storagePath: p, storageType: 'local', checksum: sha(content), ...extra }];
  return p;
}

beforeEach(() => {
  h.order = [];
  h.spawnArgs = [];
  h.spawnExit = 0;
  h.inserted = [];
  h.roleRow = { role: 'postgres', super: true, bypass: true, not_owned: 0 };
  h.createBackup.mockReset().mockResolvedValue({
    id: 'safety-1', filename: 'nucrm_full_x.dump.enc', storagePath: '/x/nucrm_full_x.dump.enc', storageType: 'local',
    sizeBytes: 10, durationMs: 1, checksum: 'c', checksumAlgorithm: 'sha256', offsite: false, encrypted: true, localPath: '/x',
  });
  h.decrypt.mockReset();
  h.download.mockReset();
  backupDir = mkdtempSync(path.join(tmpdir(), 'restore-audit-'));
  vi.stubEnv('BACKUP_LOCAL_DIR', backupDir);
  vi.stubEnv('DATABASE_URL', 'postgresql://app:apppw@db:5432/nucrm');
  vi.stubEnv('BACKUP_DATABASE_URL', 'postgresql://nucrm_backup:bpw@db:5432/nucrm');
  vi.stubEnv('RESTORE_DATABASE_URL', 'postgresql://owner:opw@db:5432/nucrm');
});
afterEach(() => vi.unstubAllEnvs());

describe('pg_restore flags', () => {
  it('restores all-or-nothing', () => {
    const args = mod.pgRestoreArgs('/tmp/x.dump');
    expect(args).toEqual(expect.arrayContaining(['--clean', '--if-exists', '--single-transaction', '--exit-on-error']));
    expect(args[args.length - 1]).toBe('/tmp/x.dump');
  });
});

describe('resolveRestoreDatabaseUrl', () => {
  it('prefers RESTORE_DATABASE_URL, then BACKUP_DATABASE_URL, never DATABASE_URL', () => {
    expect(mod.resolveRestoreDatabaseUrl()).toContain('owner:opw');
    vi.stubEnv('RESTORE_DATABASE_URL', '');
    expect(mod.resolveRestoreDatabaseUrl()).toContain('nucrm_backup');
    vi.stubEnv('BACKUP_DATABASE_URL', '');
    expect(() => mod.resolveRestoreDatabaseUrl()).toThrow(/RESTORE_DATABASE_URL/);
  });

  it('refuses a restore connection aimed at a different database than the app', () => {
    vi.stubEnv('RESTORE_DATABASE_URL', 'postgresql://owner:opw@db:5432/other');
    expect(() => mod.resolveRestoreDatabaseUrl()).toThrow(/"other".*"nucrm"/);
  });
});

describe('restoreDatabaseFromBackup', () => {
  it('checks the role, verifies, takes a safety dump, then runs pg_restore as the restore role', async () => {
    const p = localBackup('nucrm_full_a.dump', 'archive-bytes');
    const result = await mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'admin-1' });
    expect(h.order).toEqual(['catalog', 'role-check', 'safety-dump', 'pg_restore']);
    expect(h.createBackup).toHaveBeenCalledWith({ backupType: 'full', initiatedBy: 'admin-1', initiatedAuto: false });
    const restore = h.spawnArgs[0]!;
    expect(restore.args).toContain('--single-transaction');
    expect(restore.args[restore.args.length - 1]).toBe(p);
    expect(restore.env.PGPASSWORD).toBe('opw'); // the owner role, not the app role
    expect(restore.args.join(' ')).not.toContain('opw'); // never on the command line
    expect(result.safetyBackup.id).toBe('safety-1');
    // backup_records is in the dump, so the safety dump's row is written back.
    expect(h.inserted[0]).toMatchObject({ id: 'safety-1', status: 'completed', metadata: { pre_restore_safety_dump: true } });
    expect(existsSync(p)).toBe(true); // a local artefact is never deleted
  });

  it('refuses on a checksum mismatch before the safety dump or any restore', async () => {
    localBackup('nucrm_full_b.dump', 'archive-bytes', { checksum: sha('something else') });
    await expect(mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' })).rejects.toThrow(/Checksum mismatch/);
    expect(h.order).not.toContain('safety-dump');
    expect(h.spawnArgs).toHaveLength(0);
  });

  it('refuses a backup with no recorded checksum', async () => {
    localBackup('nucrm_full_c.dump', 'archive-bytes', { checksum: null });
    await expect(mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' })).rejects.toThrow(/No checksum recorded/);
    expect(h.spawnArgs).toHaveLength(0);
  });

  it('verifies the encrypted artefact, then decrypts it and restores the plaintext', async () => {
    const p = localBackup('nucrm_full_d.dump.enc', 'ciphertext');
    await mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' });
    expect(h.order).toEqual(['catalog', 'role-check', 'decrypt', 'safety-dump', 'pg_restore']);
    expect(h.decrypt.mock.calls[0]![0]).toBe(p);
    const restored = h.spawnArgs[0]!.args.at(-1)!;
    expect(restored).not.toBe(p);
    expect(restored.endsWith('restore.dump')).toBe(true);
    expect(existsSync(restored)).toBe(false); // decrypted plaintext is cleaned up
  });

  it('refuses a role that is not superuser and does not own the schema, before the safety dump', async () => {
    localBackup('nucrm_full_e.dump', 'archive-bytes');
    h.roleRow = { role: 'nucrm_backup', super: false, bypass: true, not_owned: 212 };
    await expect(mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' })).rejects.toThrow(/does not own 212/);
    h.roleRow = { role: 'nucrm_app', super: false, bypass: false, not_owned: 0 };
    await expect(mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' })).rejects.toThrow(/BYPASSRLS/);
    expect(h.order).not.toContain('safety-dump');
  });

  it('refuses schema-only and selective backups', async () => {
    localBackup('nucrm_schema_f.dump', 'x', { backupType: 'schema' });
    await expect(mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' })).rejects.toThrow(/Only full backups/);
    expect(h.order).toEqual(['catalog']);
  });

  it('does not restore when the safety dump fails', async () => {
    localBackup('nucrm_full_g.dump', 'archive-bytes');
    h.createBackup.mockRejectedValueOnce(new Error('pg_dump failed with code 1'));
    await expect(mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' })).rejects.toThrow('pg_dump failed');
    expect(h.spawnArgs).toHaveLength(0);
  });

  it('reports a failed pg_restore as rolled back', async () => {
    localBackup('nucrm_full_h.dump', 'archive-bytes');
    h.spawnExit = 1;
    await expect(mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' })).rejects.toThrow(/rolled back/);
    expect(h.inserted).toHaveLength(0);
  });

  it('refuses a local path outside the backup directory', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'elsewhere-'));
    const p = path.join(outside, 'x.dump');
    writeFileSync(p, 'archive-bytes');
    h.rows = [{ id: 'b1', status: 'completed', backupType: 'full', storagePath: p, storageType: 'local', checksum: sha('archive-bytes') }];
    await expect(mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' })).rejects.toThrow(/outside the backup directory/);
  });

  it('downloads an off-site backup through the resolved S3 config and deletes the download afterwards', async () => {
    vi.stubEnv('S3_BUCKET', 'nucrm-files');
    vi.stubEnv('BACKUP_BUCKET', '');
    vi.stubEnv('S3_ACCESS_KEY', 'AKIAEXAMPLE');
    vi.stubEnv('S3_SECRET_KEY', 'secretexample');
    vi.stubEnv('S3_ENDPOINT', 'http://minio:9000');
    vi.stubEnv('S3_REGION', 'auto');
    const dl = path.join(mkdtempSync(path.join(tmpdir(), 'dl-')), 'restore_b1.dump');
    mkdirSync(path.dirname(dl), { recursive: true });
    writeFileSync(dl, 'archive-bytes');
    h.download.mockResolvedValue(dl);
    h.rows = [{ id: 'b1', status: 'completed', backupType: 'full', storagePath: 'backups/d.dump', storageType: 's3', checksum: sha('archive-bytes') }];

    await mod.restoreDatabaseFromBackup({ backupId: 'b1', adminId: 'a' });

    expect(h.download).toHaveBeenCalledWith(
      { storagePath: 'backups/d.dump', id: 'b1' },
      {
        bucket: 'nucrm-files',
        region: 'auto',
        endpoint: 'http://minio:9000',
        credentials: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secretexample' },
      },
    );
    expect(existsSync(dl)).toBe(false);
  });
});
