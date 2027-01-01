/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { requireAuth } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { db } from '@/drizzle/db';
import { backupRecords } from '@/drizzle/schema';
import { eq, and, desc } from 'drizzle-orm';
import { logError } from '@/lib/errors-server';
import { logSuperAdminAction } from '@/lib/audit/super-admin';
import { withApiRoute } from '@/lib/api/with-api-route';
import { setSuperAdminContext } from '@/lib/db/rls';
import { apiFail } from '@/lib/api/api-envelope';
import { BACKUP_JOB_OPTIONS, type BackupJobPayload } from '@/lib/backups/backup-job';

// GET: list available backups for restore
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Super admin required' }, { status: 403 });

    // PP-031: backupRecords is deny-by-default RLS; only app.is_super_admin
    // admits a platform-wide read, and the plain `db` handle set nothing, so
    // the Restore page listed zero of the 132 stored backups.
    await setSuperAdminContext();

    const backups = await db
      .select({
        id: backupRecords.id,
        backupType: backupRecords.backupType,
        status: backupRecords.status,
        sizeBytes: backupRecords.sizeBytes,
        storagePath: backupRecords.storagePath,
        storageType: backupRecords.storageType,
        durationMs: backupRecords.durationMs,
        createdAt: backupRecords.createdAt,
        completedAt: backupRecords.completedAt,
        expiresAt: backupRecords.expiresAt,
        metadata: backupRecords.metadata,
      })
      .from(backupRecords)
      .where(eq(backupRecords.status, 'completed'))
      .orderBy(desc(backupRecords.completedAt))
      .limit(30);

    return NextResponse.json({ data: backups });
 
 
  } catch (err) {
    await logError({ error: err, context: 'superadmin/restore GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

const restoreSchema = z.object({
  backup_id: z.string().min(1),
  confirm_restore: z.boolean(),
});

// POST: restore from a specific backup
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Super admin required' }, { status: 403 });

    // A restore is the most dangerous operation after a hard-delete: it replaces
    // live data with a backup. Rate-limit to at most 1 per hour per admin.
    const limited = await rateLimitMutating(request, 'restore', 'post');
    if (limited) return limited;

    const body = await readJsonBody(request);
    const validated = validateBody(restoreSchema, body);
    if (validated instanceof NextResponse) return validated;
    const { backup_id, confirm_restore } = validated.data;

    // The restore replaces live data with the archive, and restoreSchema
    // only required a boolean, not a true one. Nothing ever hit that gap because
    // PP-031 made the lookup below answer 404 for every id. Enforce the flag the
    // way selective-restore/execute:52 does for REPLACE mode.
    if (!confirm_restore) {
      return NextResponse.json(
        { error: 'Set confirm_restore: true to restore. This replaces live data with the backup.' },
        { status: 400 },
      );
    }

    // PP-031: same RLS-blind read as GET; without it a real backup id 404s.
    await setSuperAdminContext();

    const [backup] = await db
      .select()
      .from(backupRecords)
      .where(and(eq(backupRecords.id, backup_id), eq(backupRecords.status, 'completed')))
      .limit(1);

    if (!backup) return NextResponse.json({ error: 'Backup not found' }, { status: 404 });

    // Only a full dump can replace the live database: a schema-only archive
    // with --clean would swap every table for an empty one, and a selective
    // archive is plain SQL that pg_restore cannot read.
    if (backup.backupType !== 'full') {
      return NextResponse.json(
        apiFail('RESTORE_REFUSED', `Only full backups can be restored over the live database (this one is "${backup.backupType}").`),
        { status: 409 },
      );
    }

    // The restore runs in the backup worker (lib/backups/database-restore.ts):
    // checksum check, decryption, a safety dump, then one all-or-nothing
    // pg_restore as the schema owner. Same queue and polling as #4993.
    const adminEmail = ctx.user?.email || '';
    const payload: BackupJobPayload = { kind: 'database-restore', backupId: backup.id, adminId: ctx.userId, adminEmail };
    const { enqueueJob, getWorkerHeartbeat } = await import('@/lib/queue/index');
    let jobId: string;
    try {
      const heartbeat = await getWorkerHeartbeat();
      if (heartbeat?.workers?.['backup'] !== true) {
        return NextResponse.json(
          apiFail('WORKER_UNAVAILABLE', 'The background worker is not running, so the restore was not started. Start the worker process and try again.'),
          { status: 503 },
        );
      }
      jobId = await enqueueJob('backup', payload, BACKUP_JOB_OPTIONS);
    } catch (err) {
      void logError({ error: err, context: 'superadmin/restore POST enqueue', level: 'warning' });
      return NextResponse.json(
        apiFail('QUEUE_UNAVAILABLE', 'The job queue is unavailable, so the restore was not started. Check REDIS_URL and that Redis is running.'),
        { status: 503 },
      );
    }

    await logSuperAdminAction({
      adminId: ctx.userId,
      adminEmail,
      action: 'restore.requested',
      targetType: 'backup',
      targetId: backup.id,
      metadata: { jobId, kind: 'database-restore', storagePath: backup.storagePath },
    });

    return NextResponse.json(
      { data: { jobId, kind: 'database-restore', status: 'queued', statusUrl: `/api/superadmin/backups?job=${encodeURIComponent(jobId)}` } },
      { status: 202 },
    );
  } catch (err) {
    await logError({ error: err, context: 'superadmin/restore POST', requestMethod: 'POST' });
    return apiError(err);
  }
});

