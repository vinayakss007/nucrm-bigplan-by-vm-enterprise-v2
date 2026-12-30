/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Deep Health Check Endpoint (Admin-only)
 *
 * Returns structured health information:
 * - Database connectivity + pool stats
 * - Redis connectivity
 * - Disk space for backup storage
 * - Last successful backup time + age
 * - Migration version
 * - Overall status: healthy / degraded / unhealthy
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { checkDatabaseHealth } from '@/lib/db/safe-connection';
import { cache } from '@/lib/cache';
import type { DatabaseHealthResult } from '@/lib/db/safe-connection';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { summarizeAlertingConfig, type AlertingConfigSummary } from '@/lib/observability/alerting-config';

// -------------------------------------------------------------------
// Types
// -------------------------------------------------------------------

interface RedisHealthResult {
  status: 'healthy' | 'degraded' | 'unhealthy';
  latencyMs?: number;
}

interface DiskHealthResult {
  status: 'healthy' | 'degraded' | 'unhealthy';
  freeBytes?: number;
  totalBytes?: number;
  usagePercent?: number;
  error?: string;
}

interface BackupHealthResult {
  lastBackupTime: string | null;
  ageMinutes: number | null;
  status: 'healthy' | 'degraded' | 'unhealthy';
  /** Why the status is not healthy: no live completed backup, too old, or the read failed. */
  reason?: 'none' | 'stale' | 'query_failed';
}

/**
 * A backup older than this is stale. The nightly dump runs every 24 h, so a
 * 24 h cut-off flagged every night whose run finished a little later than the
 * one before. 25 h is the threshold /api/cron/backup-health alerts on.
 */
const BACKUP_STALE_AFTER_MINUTES = 25 * 60;

interface MigrationHealthResult {
  currentVersion: string | null;
  status: 'healthy' | 'unknown';
}

interface EmailHealthResult {
  configured: boolean;
  provider: 'resend' | 'smtp' | 'console (dev)' | 'none';
  status: 'healthy' | 'degraded';
}

interface SystemHealthResponse {
  status: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  database: DatabaseHealthResult;
  redis: RedisHealthResult;
  disk: DiskHealthResult;
  backup: BackupHealthResult;
  migration: MigrationHealthResult;
  email: EmailHealthResult;
  /**
   * #2542 — which alert channels can actually reach a human. Booleans and
   * variable NAMES only, never a webhook URL, token or DSN. `configured: false`
   * in production means nothing pages anyone, which is the state the register
   * recorded as "no alert has ever been delivered".
   */
  alerting: AlertingConfigSummary;
}

// -------------------------------------------------------------------
// Verdict
// -------------------------------------------------------------------

/**
 * #3575 — collapse the component statuses into the top-level verdict.
 *
 * Every component can report `unhealthy` (disk >90%, a failed backup query,
 * Redis down, an unconfigured production email/alert channel). The old code
 * downgraded ALL of those to `degraded` whenever the database was up, so the
 * endpoint emitted sub-statuses it could never reflect in its own verdict and
 * answered HTTP 200 for a full disk. The database is not a special case: it is
 * one component among six, and `unhealthy` means `unhealthy`.
 */
export function overallHealthStatus(
  statuses: ReadonlyArray<string>,
): 'healthy' | 'degraded' | 'unhealthy' {
  if (statuses.includes('unhealthy')) return 'unhealthy';
  if (statuses.includes('degraded')) return 'degraded';
  return 'healthy';
}

// -------------------------------------------------------------------
// Handler
// -------------------------------------------------------------------

export const GET = withApiRoute(async (request: NextRequest) => {
  // Auth: require superadmin
  const authResult = await requireAuth(request);
  if (authResult instanceof NextResponse) return authResult;
  if (!authResult.isSuperAdmin) {
    return NextResponse.json(apiFail('FORBIDDEN', 'Super admin access required'), { status: 403 });
  }

  const health: SystemHealthResponse = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    database: {
      healthy: false,
      reachable: false,
      latencyMs: 0,
      poolStats: { totalCount: 0, idleCount: 0, waitingCount: 0 },
    },
    redis: { status: 'unhealthy' },
    disk: { status: 'unknown' as 'healthy' | 'degraded' | 'unhealthy' },
    backup: { lastBackupTime: null, ageMinutes: null, status: 'unhealthy' },
    migration: { currentVersion: null, status: 'unknown' },
    email: { configured: false, provider: 'none', status: 'degraded' },
    alerting: summarizeAlertingConfig(),
  };

  // Email provider configuration (#1041) — a missing provider in production is
  // 'degraded': the app runs, but password resets / invites / notifications
  // won't send. Surfacing it here makes the silent gap observable.
  try {
    const { getEmailProviderStatus } = await import('@/lib/email/service');
    const emailStatus = getEmailProviderStatus();
    health.email = {
      ...emailStatus,
      status: emailStatus.configured || process.env.NODE_ENV !== 'production' ? 'healthy' : 'degraded',
    };
  } catch {
    health.email = { configured: false, provider: 'none', status: 'degraded' };
  }

  // #2542 — re-read the alerting summary now that the email provider has
  // answered, so the email channel in this block agrees with `health.email`
  // instead of re-deriving it (the panel and the sender disagreeing is the
  // #1041 failure, not a second opinion).
  health.alerting = summarizeAlertingConfig(process.env, {
    emailConfigured: health.email.configured,
  });

  // 1. Database health
  try {
    health.database = await checkDatabaseHealth();
  } catch {
    health.database = {
      healthy: false,
      reachable: false,
      latencyMs: 0,
      poolStats: { totalCount: 0, idleCount: 0, waitingCount: 0 },
      error: 'Failed to check database health',
    };
  }

  // 2. Redis health
  try {
    const redisHealth = await cache.health();
    if (redisHealth.status === 'healthy' || redisHealth.status === 'slow') {
      health.redis = {
        status: redisHealth.status === 'healthy' ? 'healthy' : 'degraded',
        latencyMs: redisHealth.latency,
      };
    } else {
      health.redis = { status: 'unhealthy', latencyMs: redisHealth.latency };
    }
  } catch {
    health.redis = { status: 'unhealthy' };
  }

  // 3. Disk space (backup directory)
  try {
    const { statfs } = await import('fs/promises');
    const backupDir = (await import('@/lib/backups/paths')).resolveBackupDir();

    let stats;
    try {
      stats = await statfs(backupDir);
    } catch {
      // Fallback to root filesystem
      stats = await statfs('/');
    }

    const total = Number(stats.blocks) * Number(stats.bsize);
    const available = Number(stats.bavail) * Number(stats.bsize);
    const usagePercent = total > 0 ? Math.round(((total - available) / total) * 100) : 0;

    health.disk = {
      status: usagePercent > 90 ? 'unhealthy' : usagePercent > 75 ? 'degraded' : 'healthy',
      freeBytes: available,
      totalBytes: total,
      usagePercent,
    };
  } catch {
    health.disk = { status: 'degraded', error: 'Unable to check disk space' };
  }

  // 4. Last backup time
  try {
    const { withSecurityContext } = await import('@/lib/db/rls');
    const { sql } = await import('drizzle-orm');
    // #3569: the catalog is `backup_records`, not `backups` (no such table or
    // view exists), and completion is stamped in `completed_at` — `created_at`
    // is not a column on it. Querying the old names threw on every request, so
    // this section was permanently `unhealthy` for a reason unrelated to
    // backups and a genuinely stale backup could never be reported.
    //
    // Read under the platform context, like every other backup_records
    // reader and writer, instead of the bare pool. Today the
    // `backup_records_read_all` policy (0054) admits the bare read too; the
    // context keeps this check correct if that policy is ever narrowed.
    // A soft-deleted backup (superadmin DELETE stamps deleted_at) is not a
    // backup anyone can restore, so it must not make the check look fresh.
    const backupResult = await withSecurityContext((tx) => tx.execute<{ last_backup: string | Date | null }>(
      sql`SELECT MAX(completed_at) AS last_backup FROM backup_records WHERE status = 'completed' AND deleted_at IS NULL`
    ));
    const lastBackup = backupResult.rows?.[0]?.last_backup;
    if (lastBackup) {
      const ageMs = Date.now() - new Date(lastBackup).getTime();
      const ageMinutes = Math.round(ageMs / 60_000);
      const stale = ageMinutes > BACKUP_STALE_AFTER_MINUTES;
      health.backup = {
        lastBackupTime: new Date(lastBackup).toISOString(),
        ageMinutes,
        status: stale ? 'degraded' : 'healthy',
        ...(stale ? { reason: 'stale' as const } : {}),
      };
    } else {
      health.backup = { lastBackupTime: null, ageMinutes: null, status: 'degraded', reason: 'none' };
    }
  } catch {
    health.backup = { lastBackupTime: null, ageMinutes: null, status: 'unhealthy', reason: 'query_failed' };
  }

  // 5. Migration version
  try {
    const { getPool } = await import('@/lib/db/pool');
    const pool = getPool();
    // #3572: the ledger lives in the `drizzle` schema (see scripts/migrate.ts
    // and scripts/migration-status.ts); public's search_path cannot see it, so
    // the unqualified name threw on every request and this section was stuck
    // at `unknown` — a monitor that never reported the deployed version.
    const vResult = await pool.query(
      `SELECT MAX(id)::text AS version FROM "drizzle"."__drizzle_migrations"`
    );
    health.migration = {
      currentVersion: vResult.rows[0]?.version || null,
      status: 'healthy',
    };
  } catch {
    health.migration = { currentVersion: null, status: 'unknown' };
  }

  // Compute overall status
  const statuses = [
    health.database.healthy ? 'healthy' : 'unhealthy',
    health.redis.status,
    health.disk.status,
    health.backup.status,
    health.email.status,
    // #2542 — "nothing can page a human" is a degraded production system, and
    // the health endpoint is where that verdict belongs: it is the one surface
    // an uptime check reads, so the claim stops being unverifiable.
    health.alerting.status,
  ];

  health.status = overallHealthStatus(statuses);

  const statusCode = health.status === 'unhealthy' ? 503 : 200;
  return NextResponse.json(health, { status: statusCode });
});
