/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { backupRecords, backupSchedules, criticalDataBackups, tenants, users } from '@/drizzle/schema';
import { eq, sql, desc } from 'drizzle-orm';
import { BACKUP_JOB_OPTIONS, type BackupJobPayload } from '@/lib/backups/backup-job';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createBackupSchema } from '@/lib/api/schemas';
import { logSuperAdminAction } from '@/lib/audit/super-admin';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { setSuperAdminContext } from '@/lib/db/rls';
import { apiFail } from '@/lib/api/api-envelope';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { searchParams } = new URL(request.url);
    const list = searchParams.get('list');
    const critical = searchParams.get('critical');
    const jobId = searchParams.get('job');

    // #4993: status of a queued backup/restore, polled by the console.
    if (jobId !== null) {
      if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });
      if (!/^[A-Za-z0-9:_-]{1,64}$/.test(jobId)) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid job id'), { status: 400 });
      const { getJobStatus } = await import('@/lib/queue/index');
      const status = await getJobStatus('backup', jobId);
      if (!status) return NextResponse.json(apiFail('NOT_FOUND', 'Job not found or expired'), { status: 404 });
      return NextResponse.json({ data: status });
    }

    if (critical === 'true') {
      if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

      // PP-031: these reads hit deny-by-default RLS tables whose policy only
      // admits a platform-wide view through app.is_super_admin, which the plain
      // `db` handle never sets.
      await setSuperAdminContext();

      const [deleted, statsRes] = await Promise.all([
        db.select()
          .from(criticalDataBackups)
          .orderBy(desc(criticalDataBackups.backedUpAt))
          .limit(50)
          ,

        db.select({
          totalBackups: sql<number>`count(*)::int`,
          restorable: sql<number>`count(*) FILTER (WHERE ${criticalDataBackups.canRestore} = true)::int`,
          deletedRecords: sql<number>`count(*) FILTER (WHERE ${criticalDataBackups.operation} = 'delete')::int`,
          updatedRecords: sql<number>`count(*) FILTER (WHERE ${criticalDataBackups.operation} = 'update')::int`,
        })
        .from(criticalDataBackups)
        .then(rows => rows[0])
        ,
      ]);

      // Get table breakdown
      const tableStats = await db
        .select({ 
          tableName: criticalDataBackups.tableName, 
          count: sql<number>`count(*)::int` 
        })
        .from(criticalDataBackups)
        .groupBy(criticalDataBackups.tableName)
        ;

 
 
      const stats: {
        totalBackups: number; restorable: number; deletedRecords: number; updatedRecords: number;
        by_table?: { tableName: string; count: number }[];
      } = statsRes || { totalBackups: 0, restorable: 0, deletedRecords: 0, updatedRecords: 0 };
      stats.by_table = tableStats;

      // #1300: standardize on { data }; keep top-level keys for backward compat.
      return NextResponse.json({ data: { deleted, stats }, deleted, stats });
    }

    if (list === 'recent') {
      // The admin view is deliberately platform-wide, so it needs the GUC; the
      // tenant view must NOT get it, or RLS would stop enforcing the very
      // isolation this branch's tenantFilter is there to provide.
      if (ctx.isSuperAdmin) await setSuperAdminContext();

      const tenantFilter = ctx.isSuperAdmin
        ? undefined
        : eq(sql`${backupRecords.metadata}->>'tenant_id'`, ctx.tenantId);

      const backups = await db
        .select({
          id: backupRecords.id,
          backupType: backupRecords.backupType,
          status: backupRecords.status,
          // Auto vs manual, for the console's Type column (#4986).
          initiatedAuto: backupRecords.initiatedAuto,
          sizeBytes: backupRecords.sizeBytes,
          storagePath: backupRecords.storagePath,
          storageType: backupRecords.storageType,
          durationMs: backupRecords.durationMs,
          createdAt: backupRecords.createdAt,
          completedAt: backupRecords.completedAt,
          expiresAt: backupRecords.expiresAt,
          metadata: backupRecords.metadata,
          initiatedByName: users.fullName,
          tenantName: tenants.name,
        })
        .from(backupRecords)
        .leftJoin(users, eq(users.id, backupRecords.createdBy))
        // PP-031b: `tenants.id = metadata->>'tenant_id'` compared uuid to text and
        // aborted with 42883 (`operator does not exist: uuid = text`) on EVERY
        // request — the error was swallowed below and answered 200 with an empty
        // list. Comparing on the text side keeps a malformed/non-uuid metadata
        // value a non-match instead of a new 22P02.
        .leftJoin(tenants, eq(sql`${tenants.id}::text`, sql`${backupRecords.metadata}->>'tenant_id'`))
        .where(tenantFilter)
        .orderBy(desc(backupRecords.createdAt))
        .limit(50)
        ;
      
      // #1300: standardize list responses on the { data } envelope. `backups`
      // is retained for backward compatibility with existing consumers during
      // the transition (both point at the same array).
      return NextResponse.json({ data: backups, backups });
    }

    // Default: return schedules (superadmin only)
    if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    // PP-031: backup_schedules has the same super-admin branch, so the Schedules
    // tab listed zero rows even where schedules exist.
    await setSuperAdminContext();

    const schedules = await db
      .select({
        id: backupSchedules.id,
        tenantId: backupSchedules.tenantId,
        scheduleType: backupSchedules.scheduleType,
        backupType: backupSchedules.backupType,
        retentionDays: backupSchedules.retentionDays,
        enabled: backupSchedules.enabled,
        lastRunAt: backupSchedules.lastRunAt,
        nextRunAt: backupSchedules.nextRunAt,
        createdAt: backupSchedules.createdAt,
        tenantName: tenants.name,
      })
      .from(backupSchedules)
      .leftJoin(tenants, eq(tenants.id, backupSchedules.tenantId))
      .orderBy(desc(backupSchedules.createdAt))
      ;

    // #1300: standardize on { data }; keep `schedules` for backward compat.
    return NextResponse.json({ data: schedules, schedules });
 
 
  } catch (err) { 
    await logError({ error: err, context: 'superadmin/backups GET', requestMethod: 'GET' });
    return apiError(err); 
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    // PP-031: both halves of the tenant_isolation policy (USING and WITH CHECK)
    // carry the super-admin branch, so the metadata write below matched nothing
    // without it — the tenant_id the admin passed was silently dropped.
    await setSuperAdminContext();

    let body;
    try { body = await readJsonBody(request); } catch (err) { void logError({ error: err, context: 'superadmin/backups POST JSON parse', level: 'warning' }); return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }

    const parsed = validateBody(createBackupSchema, body);
    if (parsed instanceof NextResponse) return parsed;

    // #4993: the dump and the restore run in the worker (lib/backups/backup-job.ts),
    // not in this request. The route checks a worker is alive, enqueues, audits
    // the request, and answers 202 with a job id the console polls via ?job=.
    const adminEmail = ctx.user?.email || '';
    const payload: BackupJobPayload = parsed.data.action === 'restore' && parsed.data.backupId
      ? { kind: 'restore', backupId: parsed.data.backupId, adminId: ctx.userId, adminEmail }
      : { kind: 'create', backupType: parsed.data.backup_type, tenantId: parsed.data.tenant_id, adminId: ctx.userId, adminEmail };

    const { enqueueJob, getWorkerHeartbeat } = await import('@/lib/queue/index');
    let jobId: string;
    try {
      // A job nobody drains is worse than a refusal: the console would poll
      // "waiting" forever. Refuse unless a worker reports the backup queue running.
      const heartbeat = await getWorkerHeartbeat();
      if (heartbeat?.workers?.['backup'] !== true) {
        return NextResponse.json(
          apiFail('WORKER_UNAVAILABLE', 'The background worker is not running, so the backup was not started. Start the worker process and try again.'),
          { status: 503 },
        );
      }
      jobId = await enqueueJob('backup', payload, BACKUP_JOB_OPTIONS);
    } catch (err) {
      void logError({ error: err, context: 'superadmin/backups POST enqueue', level: 'warning' });
      return NextResponse.json(
        apiFail('QUEUE_UNAVAILABLE', 'The job queue is unavailable, so the backup was not started. Check REDIS_URL and that Redis is running.'),
        { status: 503 },
      );
    }

    await logSuperAdminAction({
      adminId: ctx.userId,
      adminEmail,
      action: payload.kind === 'restore' ? 'restore.requested' : 'backup.requested',
      metadata: payload.kind === 'restore'
        ? { backupId: payload.backupId, jobId }
        : { backupType: payload.backupType, tenantId: payload.tenantId, jobId },
    });

    return NextResponse.json({ data: { jobId, kind: payload.kind, status: 'queued' } }, { status: 202 });
 
 
  } catch (err) { 
    await logError({ error: err, context: 'superadmin/backups POST', requestMethod: 'POST' });
    // A BackupConfigurationError (no BYPASSRLS dump role, no DATABASE_URL) is now
    // raised in the worker; it reaches the console as the job's failedReason.
    return apiError(err); 
  }
});

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    // PP-031: the concurrency guard's read and the UPDATE both key off
    // backup_schedules, so without the platform context every edit answered
    // "Schedule not found" for a schedule that exists.
    await setSuperAdminContext();

    const body = await readJsonBody(request);
    const { id, enabled, schedule_type, retention_days } = body as {
      id?: string;
      enabled?: boolean;
      schedule_type?: string;
      retention_days?: number;
    };

    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

    const guardResult = await concurrencyGuard(db, backupSchedules, id, undefined, body.expectedUpdatedAt);
    if (guardResult) return guardResult;

    const updates: Record<string, unknown> = {};
    if (typeof enabled === 'boolean') updates.enabled = enabled;
    if (schedule_type) updates.scheduleType = schedule_type;
    if (typeof retention_days === 'number' && retention_days > 0) updates.retentionDays = retention_days;

    const [updated] = await db
      .update(backupSchedules)
      .set(updates)
      .where(eq(backupSchedules.id, id))
      .returning();

    if (!updated) return NextResponse.json({ error: 'Schedule not found' }, { status: 404 });

    return NextResponse.json({ ok: true, data: updated });
 
 
  } catch (err) {
    return apiError(err);
  }
});
