/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// #2127: orphan tenants must make the run LOUD (alert email + response
// field), not "green but silently incomplete".

const mockExecute = vi.fn();
vi.mock('@/drizzle/db', () => ({
  db: { execute: (...args: unknown[]) => mockExecute(...args) },
}));

// #5307: the run moved from the route (withApiRoute held the pin) into the
// backup worker's job, which pins its own connection.
vi.mock('@/lib/db/request-connection', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/request-connection')>()),
  withPinnedConnection: <T,>(fn: () => Promise<T>) => fn(),
}));

const verifyCronSecretMock = vi.fn(async () => true);
vi.mock('@/lib/auth/cron', () => ({
  verifyCronSecret: (req: unknown) => verifyCronSecretMock(req),
}));

vi.mock('@/lib/cache', () => ({
  acquireLock: vi.fn(async () => ({ acquired: true })),
}));

vi.mock('@/lib/db/rls', () => ({
  setSuperAdminContext: vi.fn(async () => {}),
  setTenantContext: vi.fn(async () => {}),
}));

// #3408: sendAlertEmail now hands back the SendResult the caller branches on,
// so the fake has to be a send that succeeded rather than `undefined`.
const sendAlertEmailMock = vi.fn(async () => ({ success: true, provider: 'unit' }));
vi.mock('@/lib/email/alerts', () => ({
  sendAlertEmail: (subject: string, message: string) => sendAlertEmailMock(subject, message),
}));

vi.mock('@/lib/errors-server', () => ({
  logError: vi.fn(async () => {}),
}));

const exportAllMock = vi.fn(async () => ({
  dataSize: 1, tableCount: 1, totalRecords: 1, tables: {},
}));
vi.mock('@/lib/tenant-data-export', () => ({
  TenantDataExporter: vi.fn(function () {
    return { exportAll: exportAllMock };
  }),
}));

function sqlText(query: unknown): string {
  if (typeof query === 'string') return query;
  const chunks = (query as { queryChunks?: unknown[] })?.queryChunks;
  if (!Array.isArray(chunks)) return String(query);
  return chunks.map((c) => {
    if (typeof c === 'string') return c;
    const v = (c as { value?: unknown })?.value;
    return Array.isArray(v) ? v.join('') : '';
  }).join('');
}

function rows(result: Record<string, unknown>[]) {
  return { rows: result };
}

describe('cron/auto-backup skip alerting (#2127)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('alerts and reports tenants skipped for having no usable identity', async () => {
    // Values are query parameters, not text, so the owner lookup is matched
    // by call order: first tenant (tenant-ok) has an owner, second is orphaned.
    let ownerCalls = 0;
    mockExecute.mockImplementation(async (query: unknown) => {
      const text = sqlText(query);
      if (text.includes('FROM backup_schedules')) {
        return rows([{ id: 's1', tenant_id: null, schedule_type: 'daily', backup_type: 'full', retention_days: 90 }]);
      }
      if (text.includes('SELECT id FROM tenants')) {
        return rows([{ id: 'tenant-ok' }, { id: 'tenant-orphan' }]);
      }
      if (text.includes('SELECT id, owner_id, status, deleted_at FROM tenants')) {
        ownerCalls++;
        // #2393 widened this projection: the cron now reads the tenant's own
        // liveness columns from it, so a fixture must look like a LIVE row.
        return rows(ownerCalls === 1
          ? [{ owner_id: 'user-1', status: 'trialing', deleted_at: null }]
          : [{ owner_id: null, status: 'trialing', deleted_at: null }]);
      }
      if (text.includes('tenant_members')) {
        return rows([]);
      }
      if (text.includes('INSERT INTO tenant_backup_records')) {
        return rows([{ id: 'b1' }]);
      }
      return rows([]);
    });

    // #5307: the run is the backup worker's job, not the route body.
    const { runAutoBackup } = await import('@/lib/backups/auto-backup-job');
    const body = await runAutoBackup();

    expect(body.scheduled.skipped).toBe(1);
    expect(body.scheduled.skippedTenants).toEqual(['tenant-orphan']);
    expect(sendAlertEmailMock).toHaveBeenCalledTimes(1);
    const [subject, message] = sendAlertEmailMock.mock.calls[0];
    expect(subject).toContain('1 tenant(s) skipped');
    expect(message).toContain('tenant-orphan');
  });

  it('stays quiet when nothing is skipped', async () => {
    mockExecute.mockImplementation(async (query: unknown) => {
      const text = sqlText(query);
      if (text.includes('FROM backup_schedules')) {
        return rows([{ id: 's1', tenant_id: null, schedule_type: 'daily', backup_type: 'full', retention_days: 90 }]);
      }
      if (text.includes('SELECT id FROM tenants')) {
        return rows([{ id: 'tenant-ok' }]);
      }
      if (text.includes('SELECT id, owner_id, status, deleted_at FROM tenants')) {
        return rows([{ owner_id: 'user-1', status: 'trialing', deleted_at: null }]);
      }
      if (text.includes('INSERT INTO tenant_backup_records')) {
        return rows([{ id: 'b1' }]);
      }
      return rows([]);
    });

    // #5307: the run is the backup worker's job, not the route body.
    const { runAutoBackup } = await import('@/lib/backups/auto-backup-job');
    const body = await runAutoBackup();

    expect(body.scheduled.skipped).toBe(0);
    expect(body.ok).toBe(true);
    expect(sendAlertEmailMock).not.toHaveBeenCalled();
    expect(exportAllMock).toHaveBeenCalledTimes(1);
  });

  it('#71: a tenant whose write fails is still attempted-and-counted, and the rest of the run continues', async () => {
    // The live shape of this failure: tenant 9d899b56's payload breached the
    // inline size CHECK (SQLSTATE 23514), backupSingleTenant rethrew, and that
    // escape ended the whole 02:00 run at tenant 29 of 61 — the tenants after
    // it were never attempted, were not reported as skipped, and the schedule
    // bookkeeping (next_run_at) never advanced.
    let attempted = 0;
    exportAllMock.mockImplementation(async () => {
      attempted++;
      if (attempted === 2) throw new Error('chk_tenant_backup_records_backup_data_size: 23514');
      return { dataSize: 1, tableCount: 1, totalRecords: 1, tables: {} };
    });
    const executed: string[] = [];
    mockExecute.mockImplementation(async (query: unknown) => {
      const text = sqlText(query);
      executed.push(text);
      if (text.includes('FROM backup_schedules')) {
        return rows([{ id: 's1', tenant_id: null, schedule_type: 'daily', backup_type: 'full', retention_days: 90 }]);
      }
      if (text.includes('SELECT id FROM tenants')) {
        return rows([{ id: 't1' }, { id: 't2' }, { id: 't3' }]);
      }
      if (text.includes('SELECT id, owner_id, status, deleted_at FROM tenants')) {
        return rows([{ owner_id: 'user-1', status: 'trialing', deleted_at: null }]);
      }
      if (text.includes('INSERT INTO tenant_backup_records')) {
        return rows([{ id: 'b' + attempted }]);
      }
      return rows([]);
    });

    // #5307: the run is the backup worker's job, not the route body.
    const { runAutoBackup } = await import('@/lib/backups/auto-backup-job');
    const body = await runAutoBackup();

    expect(attempted).toBe(3);
    expect(body.scheduled.errors).toBe(1);
    // The run continues past the failure, but it did not fully succeed: the
    // ledger/schedulers read this flag, not the nested count.
    expect(body.ok).toBe(false);
    expect(body.scheduled.failedTenants).toEqual(['t2']);
    // The doomed schedule must not stay due forever.
    expect(executed.some((t) => t.includes('UPDATE backup_schedules SET last_run_at'))).toBe(true);
  });
});
