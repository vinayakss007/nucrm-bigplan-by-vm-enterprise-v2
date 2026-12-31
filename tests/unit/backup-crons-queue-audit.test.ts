import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * #5307: POST /api/cron/backup-verify and POST /api/cron/auto-backup did their
 * work (pg_restore into a scratch database; per-tenant exports) inside the HTTP
 * request, which the scheduler abandons after 120 s. Both now follow
 * /api/cron/backup (#5267): validate, check the worker heartbeat, enqueue a job
 * on the backup queue with attempts 1, answer 202. A missing worker is reported
 * as a failure, not a silent 202. The worker's runBackupJob runs the bodies.
 */

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  heartbeat: { workers: { backup: true } } as unknown,
  enqueue: vi.fn(),
  alertInserts: [] as Row[],
  superAdminAlerts: [] as string[],
  alertEmails: [] as string[],
  verifyOutcome: { ok: true, status: 200, body: { ok: true, backup_id: 'b-1' } } as {
    ok: boolean; status: number; body: Record<string, unknown>;
  },
  autoOutcome: { ok: true, message: 'Auto-backup complete', scheduled: { errors: 0 }, cleaned: { cleaned: 0 }, purged: { purged: 0 } } as Row & { ok: boolean },
}));

vi.mock('@/lib/auth/cron', () => ({ verifyCronSecret: vi.fn(async () => true) }));
vi.mock('@/lib/cron/cron-lock', () => ({ refuseIfCronLockHeld: vi.fn(async () => null), instrumentCronRun: (_j: string, fn: unknown) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => {}) }));
vi.mock('@/lib/email/service', () => ({
  alertSuperAdmin: vi.fn(async (subject: string) => { h.superAdminAlerts.push(subject); return { success: true }; }),
}));
vi.mock('@/lib/email/alerts', () => ({
  sendAlertEmail: vi.fn(async (subject: string) => { h.alertEmails.push(subject); return { success: true }; }),
}));
vi.mock('@/lib/queue/index', () => ({
  getWorkerHeartbeat: async () => h.heartbeat,
  enqueueJob: (...a: unknown[]) => h.enqueue(...a),
}));
vi.mock('@/drizzle/db', () => ({
  db: { query: { backupAlerts: { findFirst: async () => undefined } } },
}));
vi.mock('@/lib/db/rls', () => ({
  withSecurityContext: async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({ insert: () => ({ values: async (values: Row) => { h.alertInserts.push(values); } }) }),
  setSuperAdminContext: vi.fn(async () => {}),
}));
// runBackupJob's own imports; the job bodies are stubbed so dispatch is what is tested.
vi.mock('@/lib/db/request-connection', () => ({ withPinnedConnection: <T,>(fn: () => Promise<T>) => fn() }));
vi.mock('@/lib/backups/backup-service', () => ({ createBackup: vi.fn() }));
vi.mock('@/lib/audit/super-admin', () => ({ logSuperAdminAction: vi.fn(async () => {}) }));
vi.mock('@/lib/backups/backup-verify-job', () => ({ runBackupVerify: async () => h.verifyOutcome }));
vi.mock('@/lib/backups/auto-backup-job', () => ({ runAutoBackup: async () => h.autoOutcome }));

beforeEach(() => {
  vi.resetModules();
  h.heartbeat = { workers: { backup: true } };
  h.enqueue.mockReset().mockResolvedValue('job-9');
  h.alertInserts = []; h.superAdminAlerts = []; h.alertEmails = [];
  h.verifyOutcome = { ok: true, status: 200, body: { ok: true, backup_id: 'b-1' } };
  h.autoOutcome = { ok: true, message: 'Auto-backup complete', scheduled: { errors: 0 }, cleaned: { cleaned: 0 }, purged: { purged: 0 } };
});

const req = (p: string) => new Request(`http://localhost${p}`, { method: 'POST' }) as unknown as import('next/server').NextRequest;

describe('POST /api/cron/backup-verify only enqueues', () => {
  const post = async () => (await import('@/app/api/cron/backup-verify/route')).POST(req('/api/cron/backup-verify'));

  it('queues a verify job on the backup queue, never retried, and answers 202', async () => {
    const res = await post();
    expect(res.status).toBe(202);
    expect(h.enqueue).toHaveBeenCalledWith('backup', { kind: 'verify' }, { attempts: 1 });
    await expect(res.json()).resolves.toMatchObject({ ok: true, queued: true, jobId: 'job-9' });
    expect(h.alertInserts).toEqual([]);
  });

  it('reports a missing worker as a verify_error alert and an email, answering 503', async () => {
    h.heartbeat = { workers: { backup: false } };
    const res = await post();
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({ ok: false, code: 'BACKUP_WORKER_UNAVAILABLE' });
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.alertInserts).toEqual([expect.objectContaining({ alertType: 'verify_error' })]);
    expect(h.superAdminAlerts).toEqual(['Backup verification not started']);
  });

  it('reports a queue error the same way', async () => {
    h.enqueue.mockRejectedValue(new Error('ECONNREFUSED redis'));
    const res = await post();
    expect(res.status).toBe(503);
    expect(h.alertInserts.map((r) => r.alertType)).toEqual(['verify_error']);
  });
});

describe('POST /api/cron/auto-backup only enqueues', () => {
  const post = async () => (await import('@/app/api/cron/auto-backup/route')).POST(req('/api/cron/auto-backup'));

  it('queues an auto-backup job on the backup queue, never retried, and answers 202', async () => {
    const res = await post();
    expect(res.status).toBe(202);
    expect(h.enqueue).toHaveBeenCalledWith('backup', { kind: 'auto-backup' }, { attempts: 1 });
    await expect(res.json()).resolves.toMatchObject({ ok: true, queued: true, jobId: 'job-9' });
  });

  it('serves GET the same way (the route has always aliased it)', async () => {
    const { GET } = await import('@/app/api/cron/auto-backup/route');
    expect((await GET(req('/api/cron/auto-backup'))).status).toBe(202);
  });

  it('reports a missing worker by email and answers 503', async () => {
    h.heartbeat = null;
    const res = await post();
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({ ok: false, code: 'BACKUP_WORKER_UNAVAILABLE' });
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.alertEmails).toEqual(['Auto-backup not started']);
  });
});

describe('the routes no longer carry the job bodies', () => {
  it.each([
    ['app/api/cron/backup-verify/route.ts', /'pg_restore'|CREATE DATABASE|createPgPool|from '@\/lib\/backups\/(backup-verify-job|backup-service)'/],
    ['app/api/cron/auto-backup/route.ts', /TenantDataExporter|INSERT INTO tenant_backup_records|from '@\/lib\/backups\/auto-backup-job'|from '@\/drizzle\/db'/],
  ])('%s', (file, forbidden) => {
    const src = readFileSync(file, 'utf8');
    expect(src).not.toMatch(forbidden);
    expect(src).toMatch(/from '@\/lib\/backups\/backup-job-contract'/);
    expect(src).not.toMatch(/from '@\/lib\/backups\/backup-job'/);
    // The only lib/backups module a cron route imports is the runtime-free contract.
    const backupImports = [...src.matchAll(/from '@\/lib\/backups\/([\w-]+)'/g)].map((m) => m[1]);
    expect(backupImports).toEqual(['backup-job-contract']);
  });
});

describe('runBackupJob runs the moved bodies in the worker', () => {
  it('returns the verify outcome body on a pass', async () => {
    const { runBackupJob } = await import('@/lib/backups/backup-job');
    await expect(runBackupJob({ kind: 'verify' })).resolves.toMatchObject({ kind: 'verify', ok: true, backup_id: 'b-1' });
  });

  it('fails the job when verification fails, naming the cause', async () => {
    h.verifyOutcome = { ok: false, status: 500, body: { ok: false, cause: 'verify_failed' } };
    const { runBackupJob } = await import('@/lib/backups/backup-job');
    await expect(runBackupJob({ kind: 'verify' })).rejects.toThrow(/verify_failed/);
  });

  it('returns the auto-backup summary, and fails the job when a tenant failed', async () => {
    const { runBackupJob } = await import('@/lib/backups/backup-job');
    await expect(runBackupJob({ kind: 'auto-backup' })).resolves.toMatchObject({ kind: 'auto-backup', ok: true });
    h.autoOutcome = { ...h.autoOutcome, ok: false, scheduled: { errors: 1, failedTenants: ['t2'] } };
    await expect(runBackupJob({ kind: 'auto-backup' })).rejects.toThrow(/1 error\(s\).*t2/);
  });
});
