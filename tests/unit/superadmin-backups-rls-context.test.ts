import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { readFileSync } from 'node:fs';

/**
 * PP-031. The backups console queried through the plain `db` handle, which sets
 * no `app.is_super_admin`, so `backup_schedules` reads and `backup_records`
 * writes matched zero rows and answered 200/404 as if the data did not exist.
 *
 * Setting the context per super-admin-gated branch creates two properties a
 * status code cannot show, and they are the ones a later edit is most likely to
 * break:
 *  - the context must be established on the branch that needs it, or that branch
 *    stays exactly as blind as it was;
 *  - it must NEVER be established for a non-super-admin. `?list=recent`
 *    deliberately serves tenant users through a metadata filter, and handing
 *    them the GUC would let RLS stop enforcing the isolation the filter exists
 *    to provide.
 * Also pins the restore POST's confirmation gate, since the read it guards ends
 * in `pg_restore --clean` over live data. The backup POST's own context (the
 * tenant_id metadata write) moved to the worker with #4993; that is pinned in
 * tests/unit/backup-job-4993.test.ts.
 */

const mockCtx = { userId: 'admin-1', tenantId: 't-1', isSuperAdmin: true, user: { email: 'admin@x.test' } };
const mockRequireAuth = vi.fn();
const mockSetSuperAdminContext = vi.fn();
const mockAudit = vi.fn();
const mockRateLimit = vi.fn();
const mockCreateBackup = vi.fn();
const mockConcurrencyGuard = vi.fn();
const mockCheckFileExists = vi.fn();
const mockDownloadFromS3 = vi.fn();
const mockEnqueueJob = vi.fn();
const mockGetWorkerHeartbeat = vi.fn();
const mockGetJobStatus = vi.fn();

let rows: Record<string, unknown>[] = [];
const joinConditions: unknown[] = [];
const callOrder: string[] = [];

function makeChain<T>(resolveValue: T) {
  const chain: Record<string, unknown> = {};
  const self = new Promise<T>((res) => res(resolveValue));
  chain.from = () => chain;
  chain.leftJoin = (_table: unknown, on: unknown) => { joinConditions.push(on); return chain; };
  chain.where = () => chain;
  chain.orderBy = () => chain;
  chain.groupBy = () => chain;
  chain.limit = () => chain;
  chain.set = () => chain;
  chain.returning = () => self;
  chain.catch = (onRejected: (e: unknown) => unknown) => self.catch(onRejected);
  return Object.assign(chain, {
    then: (onFulfilled: (v: T) => unknown, onRejected: (e: unknown) => unknown) =>
      self.then(onFulfilled, onRejected),
  });
}

const mockDb = {
  // Each select gets its OWN row objects. The critical branch assigns one query's
  // result onto another's (`stats.by_table = tableStats`), so sharing one array
  // identity across calls would make the response literally circular and the
  // handler would 500 for a reason that has nothing to do with what is under test.
  select: vi.fn(() => { callOrder.push('query'); return makeChain(rows.map((r) => ({ ...r }))); }),
  update: vi.fn(() => { callOrder.push('query'); return makeChain(rows.map((r) => ({ ...r }))); }),
  insert: vi.fn(() => ({ values: vi.fn(() => Promise.resolve(rows)) })),
  execute: vi.fn(() => Promise.resolve({ rows: [] })),
};

vi.mock('@/lib/auth/middleware', () => ({ requireAuth: (...a: unknown[]) => mockRequireAuth(...a) }));
vi.mock('@/drizzle/db', () => ({ db: mockDb }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T,>(fn: T) => fn }));
vi.mock('@/lib/audit/super-admin', () => ({ logSuperAdminAction: (...a: unknown[]) => mockAudit(...a) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => {}) }));
vi.mock('@/lib/db/rls', () => ({
  setSuperAdminContext: async () => { mockSetSuperAdminContext(); callOrder.push('context'); },
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: (...a: unknown[]) => mockRateLimit(...a) }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: (...a: unknown[]) => mockConcurrencyGuard(...a) }));
vi.mock('@/lib/backups/backup-service', () => ({
  createBackup: (...a: unknown[]) => mockCreateBackup(...a),
  BackupConfigurationError: class extends Error { statusCode = 503; },
}));
// #4993: the backup POST enqueues instead of dumping inline.
vi.mock('@/lib/queue/index', () => ({
  enqueueJob: (...a: unknown[]) => mockEnqueueJob(...a),
  getWorkerHeartbeat: (...a: unknown[]) => mockGetWorkerHeartbeat(...a),
  getJobStatus: (...a: unknown[]) => mockGetJobStatus(...a),
}));
vi.mock('@/lib/restore/runtime-fs', () => ({
  downloadFromS3: (...a: unknown[]) => mockDownloadFromS3(...a),
  checkFileExists: (...a: unknown[]) => mockCheckFileExists(...a),
  deleteFile: vi.fn(async () => {}),
}));

const backupsRoute = await import('@/app/api/superadmin/backups/route');
const itemRoute = await import('@/app/api/superadmin/backups/[id]/route');
const restoreRoute = await import('@/app/api/superadmin/restore/route');

type Req = import('next/server').NextRequest;
const req = (path: string, body?: unknown): Req =>
  ({ url: `http://localhost${path}`, method: body === undefined ? 'GET' : 'POST', json: async () => body }) as unknown as Req;
const PARAMS = (id: string) => ({ params: Promise.resolve({ id }) });
const contextBeforeQuery = () =>
  callOrder.indexOf('context') !== -1 && callOrder.indexOf('context') < callOrder.indexOf('query');

beforeEach(() => {
  vi.clearAllMocks();
  rows = [{ id: 'b1', status: 'completed', storagePath: 'backups/d.sql', storageType: 'local' }];
  joinConditions.length = 0;
  callOrder.length = 0;
  mockRequireAuth.mockResolvedValue(mockCtx);
  mockRateLimit.mockResolvedValue(undefined);
  mockConcurrencyGuard.mockResolvedValue(undefined);
  mockCreateBackup.mockResolvedValue({ id: 'b1', metadata: {} });
  mockCheckFileExists.mockResolvedValue(false);
  mockGetWorkerHeartbeat.mockResolvedValue({ workers: { backup: true } });
  mockEnqueueJob.mockResolvedValue('job-42');
  mockGetJobStatus.mockResolvedValue({ id: 'job-42', state: 'active' });
});

afterEach(() => vi.unstubAllEnvs());

describe('GET /api/superadmin/backups?list=recent', () => {
  it('establishes the platform context for a super admin, before the query', async () => {
    const res = await backupsRoute.GET(req('/api/superadmin/backups?list=recent'));
    expect(res.status).toBe(200);
    expect(mockSetSuperAdminContext).toHaveBeenCalledTimes(1);
    expect(contextBeforeQuery()).toBe(true);
  });

  it('never establishes it for a tenant user, whose branch is metadata-filtered', async () => {
    mockRequireAuth.mockResolvedValue({ ...mockCtx, isSuperAdmin: false });
    const res = await backupsRoute.GET(req('/api/superadmin/backups?list=recent'));
    expect(res.status).toBe(200);
    expect(mockSetSuperAdminContext).not.toHaveBeenCalled();
  });

  it('compares the tenant join as text, so metadata cannot make the query 42883', async () => {
    // PP-031b: `tenants.id = metadata->>'tenant_id'` was uuid = text. Postgres
    // rejected every request and the branch's .catch(() => []) turned that into
    // an empty 200, so the page could not tell a broken query from no backups.
    await backupsRoute.GET(req('/api/superadmin/backups?list=recent'));
    // Rendered through the real Postgres dialect: this is the string that would
    // reach the server, so the cast has to be visible in it, not just in the
    // Drizzle expression tree.
    const rendered = joinConditions
      .map((on) => new PgDialect().sqlToQuery(on as never).sql)
      .join('\n');
    expect(rendered).toContain('::text');
    expect(rendered).toContain('tenant_id');
  });
});

describe('GET /api/superadmin/backups (schedules, critical)', () => {
  it('schedules branch sets the context; backup_schedules is RLS-guarded', async () => {
    const res = await backupsRoute.GET(req('/api/superadmin/backups'));
    expect(res.status).toBe(200);
    expect(mockSetSuperAdminContext).toHaveBeenCalledTimes(1);
    expect(contextBeforeQuery()).toBe(true);
  });

  it('refuses a non super admin without touching the context', async () => {
    mockRequireAuth.mockResolvedValue({ ...mockCtx, isSuperAdmin: false });
    const res = await backupsRoute.GET(req('/api/superadmin/backups'));
    expect(res.status).toBe(403);
    expect(mockSetSuperAdminContext).not.toHaveBeenCalled();
  });

  it('critical branch sets the context too', async () => {
    const res = await backupsRoute.GET(req('/api/superadmin/backups?critical=true'));
    expect(res.status).toBe(200);
    expect(mockSetSuperAdminContext).toHaveBeenCalledTimes(1);
  });
});

describe('PATCH /api/superadmin/backups', () => {
  it('sets the context before the concurrency guard reads the schedule', async () => {
    const res = await backupsRoute.PATCH(req('/api/superadmin/backups', { id: 's1', enabled: false }));
    expect(res.status).toBe(200);
    expect(mockSetSuperAdminContext).toHaveBeenCalledTimes(1);
    expect(contextBeforeQuery()).toBe(true);
  });
});

describe('POST /api/superadmin/backups (#4993: queued, not inline)', () => {
  const TENANT = '3f2b7c1d-9a4e-4f6b-8d2c-1e5a7b9c0d21';
  const BACKUP = '6a1f0c2e-4b3d-4e5f-9a8b-7c6d5e4f3a21';

  it('enqueues the dump with the tenant id, never retried, and answers 202 with the job id', async () => {
    const res = await backupsRoute.POST(req('/api/superadmin/backups', { backup_type: 'full', tenant_id: TENANT }));
    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toEqual({ data: { jobId: 'job-42', kind: 'create', status: 'queued' } });
    expect(mockEnqueueJob).toHaveBeenCalledWith(
      'backup',
      { kind: 'create', backupType: 'full', tenantId: TENANT, adminId: 'admin-1', adminEmail: 'admin@x.test' },
      { attempts: 1 },
    );
    expect(mockCreateBackup).not.toHaveBeenCalled();
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.requested', metadata: expect.objectContaining({ jobId: 'job-42' }) }));
  });

  it('enqueues a restore as its own job kind', async () => {
    const res = await backupsRoute.POST(req('/api/superadmin/backups', { action: 'restore', backupId: BACKUP }));
    expect(res.status).toBe(202);
    expect(mockEnqueueJob).toHaveBeenCalledWith('backup', expect.objectContaining({ kind: 'restore', backupId: BACKUP }), { attempts: 1 });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'restore.requested' }));
  });

  it('refuses with 503 when no worker drains the backup queue, and enqueues nothing', async () => {
    for (const heartbeat of [null, { workers: { backup: false } }, { workers: {} }]) {
      mockGetWorkerHeartbeat.mockResolvedValueOnce(heartbeat);
      const res = await backupsRoute.POST(req('/api/superadmin/backups', { backup_type: 'full' }));
      expect(res.status, JSON.stringify(heartbeat)).toBe(503);
      await expect(res.json()).resolves.toMatchObject({ error: { code: 'WORKER_UNAVAILABLE', message: expect.stringContaining('worker is not running') } });
    }
    expect(mockEnqueueJob).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('refuses with 503 when the queue itself is unreachable', async () => {
    mockGetWorkerHeartbeat.mockRejectedValueOnce(new Error('[Queue] Redis is unavailable'));
    const res = await backupsRoute.POST(req('/api/superadmin/backups', { backup_type: 'full' }));
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({ error: { code: 'QUEUE_UNAVAILABLE', message: expect.stringContaining('queue is unavailable') } });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('refuses a non super admin before touching the queue', async () => {
    mockRequireAuth.mockResolvedValue({ ...mockCtx, isSuperAdmin: false });
    const res = await backupsRoute.POST(req('/api/superadmin/backups', { backup_type: 'full' }));
    expect(res.status).toBe(403);
    expect(mockEnqueueJob).not.toHaveBeenCalled();
  });
});

describe('GET /api/superadmin/backups?job=<id> (#4993)', () => {
  it('reports the job state', async () => {
    const res = await backupsRoute.GET(req('/api/superadmin/backups?job=job-42'));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ data: { id: 'job-42', state: 'active' } });
    expect(mockGetJobStatus).toHaveBeenCalledWith('backup', 'job-42');
  });

  it('404s an unknown or expired job, 400s a malformed id, 403s a non super admin', async () => {
    mockGetJobStatus.mockResolvedValueOnce(null);
    expect((await backupsRoute.GET(req('/api/superadmin/backups?job=gone'))).status).toBe(404);
    expect((await backupsRoute.GET(req('/api/superadmin/backups?job=' + encodeURIComponent('a b;')))).status).toBe(400);
    mockRequireAuth.mockResolvedValue({ ...mockCtx, isSuperAdmin: false });
    expect((await backupsRoute.GET(req('/api/superadmin/backups?job=job-42'))).status).toBe(403);
  });
});

describe('DELETE /api/superadmin/backups/[id]', () => {
  it('sets the context, or the soft delete matches nothing and 404s a live row', async () => {
    const res = await itemRoute.DELETE(req('/api/superadmin/backups/b1'), PARAMS('b1'));
    expect(res.status).toBe(200);
    expect(mockSetSuperAdminContext).toHaveBeenCalledTimes(1);
    expect(contextBeforeQuery()).toBe(true);
  });

  it('does not set it for a non super admin', async () => {
    mockRequireAuth.mockResolvedValue({ ...mockCtx, isSuperAdmin: false });
    const res = await itemRoute.DELETE(req('/api/superadmin/backups/b1'), PARAMS('b1'));
    expect(res.status).toBe(403);
    expect(mockSetSuperAdminContext).not.toHaveBeenCalled();
  });

  it('GET sets it for the detail view', async () => {
    const res = await itemRoute.GET(req('/api/superadmin/backups/b1'), PARAMS('b1'));
    expect(res.status).toBe(200);
    expect(mockSetSuperAdminContext).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/superadmin/restore', () => {
  const body = (confirm: boolean) => ({ backup_id: 'b1', confirm_restore: confirm });

  it('refuses an unconfirmed restore before establishing any privileged read', async () => {
    const res = await restoreRoute.POST(req('/api/superadmin/restore', body(false)));
    expect(res.status).toBe(400);
    expect(mockSetSuperAdminContext).not.toHaveBeenCalled();
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringContaining('confirm_restore') });
  });

  it('proceeds to the lookup once confirmed, then queues the restore for the worker', async () => {
    // restoreSchema used to accept confirm_restore: false and the handler
    // discarded the value, so repairing the RLS-blind read alone would have
    // turned this into an unconfirmed pg_restore --clean over live data.
    rows = [{ id: 'b1', status: 'completed', backupType: 'full', storagePath: 'backups/d.dump', storageType: 'local' }];
    const res = await restoreRoute.POST(req('/api/superadmin/restore', body(true)));
    expect(mockSetSuperAdminContext).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(202);
    expect(mockEnqueueJob).toHaveBeenCalledWith('backup', expect.objectContaining({ kind: 'database-restore', backupId: 'b1' }), { attempts: 1 });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'restore.requested', targetId: 'b1' }));
    await expect(res.json()).resolves.toMatchObject({ data: { jobId: 'job-42', status: 'queued' } });
  });

  it('never runs the restore inside the request', () => {
    const source = readFileSync('app/api/superadmin/restore/route.ts', 'utf8');
    expect(source).not.toMatch(/pg_restore'|spawn\(/);
  });

  it('refuses a schema-only backup, which --clean would turn into an empty database', async () => {
    rows = [{ id: 'b1', status: 'completed', backupType: 'schema', storagePath: 'backups/s.dump', storageType: 'local' }];
    const res = await restoreRoute.POST(req('/api/superadmin/restore', body(true)));
    expect(res.status).toBe(409);
    expect(mockEnqueueJob).not.toHaveBeenCalled();
  });

  it('refuses with 503 when no worker drains the backup queue', async () => {
    rows = [{ id: 'b1', status: 'completed', backupType: 'full', storagePath: 'backups/d.dump', storageType: 'local' }];
    mockGetWorkerHeartbeat.mockResolvedValue({ workers: { backup: false } });
    const res = await restoreRoute.POST(req('/api/superadmin/restore', body(true)));
    expect(res.status).toBe(503);
    expect(mockEnqueueJob).not.toHaveBeenCalled();
  });

  it('rejects a malformed body before any privileged read', async () => {
    const res = await restoreRoute.POST(req('/api/superadmin/restore', { backup_id: '' }));
    expect(res.status).toBe(400);
    expect(mockSetSuperAdminContext).not.toHaveBeenCalled();
  });

  it('GET sets the context so the Restore dropdown can list completed archives', async () => {
    const res = await restoreRoute.GET(req('/api/superadmin/restore'));
    expect(res.status).toBe(200);
    expect(mockSetSuperAdminContext).toHaveBeenCalledTimes(1);
  });
});
