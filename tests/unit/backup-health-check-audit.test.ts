import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

/**
 * Database audit H2: the deep health check read backup_records on the bare
 * pool. It now reads under the platform context (withSecurityContext), skips
 * soft-deleted backups, uses the 25 h threshold /api/cron/backup-health alerts
 * on instead of the 24 h cadence itself, and says why it is not healthy.
 */

const h = vi.hoisted(() => ({
  lastBackup: null as Date | null,
  contexts: 0,
  backupSql: '' as string,
  throwOnBackup: false,
}));

vi.mock('@/lib/auth/middleware', () => ({ requireAuth: async () => ({ isSuperAdmin: true, userId: 'u' }) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T,>(fn: T) => fn }));
vi.mock('@/lib/db/safe-connection', () => ({
  checkDatabaseHealth: async () => ({ healthy: true, reachable: true, latencyMs: 1, poolStats: { totalCount: 1, idleCount: 1, waitingCount: 0 } }),
}));
vi.mock('@/lib/cache', () => ({ cache: { health: async () => ({ status: 'healthy', latency: 1 }) } }));
vi.mock('@/lib/email/service', () => ({ getEmailProviderStatus: () => ({ configured: true, provider: 'smtp' }) }));
vi.mock('@/lib/observability/alerting-config', () => ({ summarizeAlertingConfig: () => ({ status: 'healthy' }) }));
vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query: async () => ({ rows: [{ version: '165' }] }) }) }));
vi.mock('@/lib/db/rls', () => ({
  withSecurityContext: async (fn: (tx: unknown) => Promise<unknown>) => {
    h.contexts++;
    return fn({
      execute: async (query: SQL) => {
        h.backupSql = new PgDialect().sqlToQuery(query).sql;
        if (h.throwOnBackup) throw new Error('boom');
        return { rows: [{ last_backup: h.lastBackup }] };
      },
    });
  },
}));

const { GET } = await import('@/app/api/system/health/route');
type Req = import('next/server').NextRequest;
const get = async () => (await GET({ url: 'http://localhost/api/system/health' } as unknown as Req)).json();
const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000);

beforeEach(() => {
  h.contexts = 0;
  h.backupSql = '';
  h.throwOnBackup = false;
});

describe('deep health backup check (audit H2)', () => {
  it('reads the catalog under the platform context and ignores soft-deleted backups', async () => {
    h.lastBackup = hoursAgo(2);
    const body = await get();
    expect(h.contexts).toBe(1);
    expect(h.backupSql).toMatch(/FROM backup_records WHERE status = 'completed' AND deleted_at IS NULL/);
    expect(body.backup).toMatchObject({ status: 'healthy', ageMinutes: 120 });
    expect(body.backup.reason).toBeUndefined();
  });

  it('a nightly run that finishes a little later than the last one is still fresh', async () => {
    h.lastBackup = hoursAgo(24.5);
    expect((await get()).backup).toMatchObject({ status: 'healthy' });
  });

  it('reports a backup older than 25 h as stale', async () => {
    h.lastBackup = hoursAgo(26);
    expect((await get()).backup).toMatchObject({ status: 'degraded', reason: 'stale' });
  });

  it('tells "no backup" apart from "stale" and from a failed read', async () => {
    h.lastBackup = null;
    expect((await get()).backup).toMatchObject({ status: 'degraded', reason: 'none', lastBackupTime: null });
    h.throwOnBackup = true;
    expect((await get()).backup).toMatchObject({ status: 'unhealthy', reason: 'query_failed' });
  });
});
