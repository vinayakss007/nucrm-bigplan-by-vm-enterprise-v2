import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * #4993: the dump and the critical-data restore run in the worker
 * (lib/backups/backup-job.ts), not in the HTTP request. The route used to run
 * them on withApiRoute's pinned connection after setSuperAdminContext(); the
 * job must do the same or the backup_records writes (tenant_isolation, PP-031)
 * match nothing. These tests pin that ordering and the audit of the real outcome.
 */

const h = vi.hoisted(() => ({
  order: [] as string[],
  pinned: false,
  createBackup: vi.fn(),
  restore: vi.fn(),
  audit: vi.fn(async () => true),
  updateSet: vi.fn(),
  dbRestore: vi.fn(),
}));

vi.mock('@/lib/db/request-connection', () => ({
  withPinnedConnection: async (fn: () => Promise<unknown>) => {
    h.pinned = true;
    h.order.push('pin');
    try { return await fn(); } finally { h.pinned = false; }
  },
}));
vi.mock('@/lib/db/rls', () => ({
  setSuperAdminContext: async () => { h.order.push(h.pinned ? 'context(pinned)' : 'context(UNPINNED)'); },
}));
vi.mock('@/lib/backups/backup-service', () => ({
  createBackup: async (...a: unknown[]) => { h.order.push(h.pinned ? 'dump(pinned)' : 'dump(UNPINNED)'); return h.createBackup(...a); },
}));
vi.mock('@/lib/critical-data-capture', () => ({
  CriticalDataCapture: class { restoreFromBackup(...a: unknown[]) { h.order.push('restore'); return h.restore(...a); } },
}));
vi.mock('@/lib/backups/database-restore', () => ({
  restoreDatabaseFromBackup: async (...a: unknown[]) => { h.order.push(h.pinned ? 'db-restore(pinned)' : 'db-restore(UNPINNED)'); return h.dbRestore(...a); },
}));
vi.mock('@/lib/audit/super-admin', () => ({ logSuperAdminAction: h.audit }));
vi.mock('@/drizzle/schema', () => ({ backupRecords: { id: 'id' } }));
vi.mock('drizzle-orm', () => ({ eq: vi.fn(() => 'eq') }));
vi.mock('@/drizzle/db', () => ({
  db: {
    update: vi.fn(() => ({
      set: (v: unknown) => { h.order.push(h.pinned ? 'metadata(pinned)' : 'metadata(UNPINNED)'); h.updateSet(v); return { where: async () => undefined }; },
    })),
  },
}));

const { runBackupJob, BACKUP_JOB_OPTIONS } = await import('@/lib/backups/backup-job');

const admin = { adminId: 'admin-1', adminEmail: 'a@x.test' };

beforeEach(() => {
  vi.clearAllMocks();
  h.order = [];
  h.createBackup.mockResolvedValue({ id: 'b1', filename: 'nucrm_full.dump', sizeBytes: 2048 });
  h.restore.mockResolvedValue({ success: true, message: 'Restored 3 rows' });
});

describe('runBackupJob (#4993)', () => {
  it('sets the super-admin context on the pinned connection before the dump and the metadata write', async () => {
    const result = await runBackupJob({ kind: 'create', backupType: 'full', tenantId: 't-1', ...admin });
    expect(h.order).toEqual(['pin', 'context(pinned)', 'dump(pinned)', 'metadata(pinned)']);
    expect(h.updateSet).toHaveBeenCalledWith({ metadata: { tenant_id: 't-1' } });
    expect(result).toEqual({ kind: 'create', backupId: 'b1', filename: 'nucrm_full.dump', sizeBytes: 2048 });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.created', metadata: expect.objectContaining({ backupId: 'b1' }) }));
  });

  it('skips the metadata write when no tenant was given', async () => {
    await runBackupJob({ kind: 'create', backupType: 'schema', ...admin });
    expect(h.updateSet).not.toHaveBeenCalled();
  });

  it('audits a failed dump as backup.failed and rethrows, so the job is marked failed with the reason', async () => {
    h.createBackup.mockRejectedValueOnce(new Error('pg_dump failed with code 1'));
    await expect(runBackupJob({ kind: 'create', backupType: 'full', ...admin })).rejects.toThrow('pg_dump failed');
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.failed' }));
    expect(h.audit).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.created' }));
  });

  it('runs a restore under the same context and reports its real outcome', async () => {
    h.restore.mockResolvedValueOnce({ success: false, message: 'No rows restored' });
    const result = await runBackupJob({ kind: 'restore', backupId: 'cb-1', ...admin });
    expect(h.order).toEqual(['pin', 'context(pinned)', 'restore']);
    expect(result).toEqual({ kind: 'restore', success: false, message: 'No rows restored' });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'restore.failed' }));
  });

  it('runs a full database restore on the pinned super-admin connection and audits it', async () => {
    const restored = { kind: 'database-restore', backupId: 'b9', durationMs: 5, safetyBackup: { id: 's1', filename: 'f', storagePath: 'p', storageType: 'local' } };
    h.dbRestore.mockResolvedValueOnce(restored);
    const result = await runBackupJob({ kind: 'database-restore', backupId: 'b9', ...admin });
    expect(h.order).toEqual(['pin', 'context(pinned)', 'db-restore(pinned)']);
    expect(h.dbRestore).toHaveBeenCalledWith({ backupId: 'b9', adminId: 'admin-1' });
    expect(result).toEqual(restored);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'restore.executed', targetId: 'b9' }));
  });

  it('audits a failed database restore and rethrows so the job carries the reason', async () => {
    h.dbRestore.mockRejectedValueOnce(new Error('Restore refused: checksum mismatch'));
    await expect(runBackupJob({ kind: 'database-restore', backupId: 'b9', ...admin })).rejects.toThrow('checksum mismatch');
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'restore.failed', targetId: 'b9' }));
  });

  it('is never retried automatically', () => {
    expect(BACKUP_JOB_OPTIONS).toEqual({ attempts: 1 });
  });

  it('the worker consumes the backup queue serially and fails a stalled job instead of re-running it', () => {
    const worker = readFileSync('worker.ts', 'utf8');
    const block = worker.slice(worker.indexOf("new Worker(\n  'backup'"));
    expect(block).toMatch(/runBackupJob\(job\.data\)/);
    expect(block.slice(0, 900)).toMatch(/concurrency: 1, maxStalledCount: 0/);
    expect(worker).toMatch(/backup: backupWorker\.isRunning\(\)/);
    expect(worker).toMatch(/backupWorker\.close\(\)/);
  });
});
