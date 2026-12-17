/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { tenants, users, tenantBackupRecords, tenantRestoreRecords } from '@/drizzle/schema';
import { eq, and, desc, sql } from 'drizzle-orm';
import { TenantDataExporter } from '@/lib/tenant-data-export';
import { TenantDataImporter } from '@/lib/tenant-data-import';
import {
  acquireTenantRestoreLock,
  releaseTenantRestoreLock,
  type TenantRestoreLock,
} from '@/lib/tenant-restore-lock';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

const backupSchema = z.object({
  tenantId: z.string().min(1),
  includeTables: z.array(z.string()).optional(),
  backupNote: z.string().optional().nullable(),
});

const restoreSchema = z.object({
  backupId: z.string().optional(),
  tenantId: z.string().optional(),
  confirmRestore: z.boolean(),
  restoreOptions: z.object({ deleteExisting: z.boolean().optional(), skipTables: z.array(z.string()).optional() }).optional(),
});

/**
 * Per-tenant backup/restore API
 * 
 * GET    /api/admin/tenant-restore?tenantId=xxx  → Get backup info for a tenant
 * POST   /api/admin/tenant-restore                → Backup a tenant's data
 * PUT    /api/admin/tenant-restore                → Restore a tenant's data from backup
 * DELETE /api/admin/tenant-restore?backupId=xxx   → Delete a tenant backup
 */

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) {
      return NextResponse.json(apiFail('SUPER_ADMIN_ONLY', 'Super admin only'), { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const tenantId = searchParams.get('tenantId');
    const listBackups = searchParams.get('listBackups');
    const backupId = searchParams.get('backupId');

    // List all tenants with backup status
    if (!tenantId && !listBackups) {
      const results = await db.select({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        createdAt: tenants.createdAt,
        ownerId: tenants.ownerId,
        ownerEmail: users.email,
        // #2755: COUNT(*) is int8, which node-postgres returns as a STRING
        // (no setTypeParser in this repo). Cast so the JSON `backupCount` is a
        // number, matching the other list routes' `count(*)::int` convention.
        backupCount: sql<number>`(SELECT COUNT(*)::int FROM tenant_backup_records WHERE tenant_id = ${tenants.id} AND status = 'completed')`,
        lastBackup: sql<Date>`(SELECT MAX(created_at) FROM tenant_backup_records WHERE tenant_id = ${tenants.id} AND status = 'completed')`
      })
      .from(tenants)
      .leftJoin(users, eq(tenants.ownerId, users.id))
      .orderBy(desc(tenants.createdAt));

      return NextResponse.json({ tenants: results });
    }

    // List backups for a specific tenant
    if (listBackups && tenantId) {
      const results = await db.query.tenantBackupRecords.findMany({
        where: eq(tenantBackupRecords.tenantId, tenantId),
        orderBy: [desc(tenantBackupRecords.createdAt)],
        limit: 50
      });
      return NextResponse.json({ backups: results });
    }

    // Get details of a specific backup
    if (backupId) {
      const result = await db.query.tenantBackupRecords.findFirst({
        where: eq(tenantBackupRecords.id, backupId),
        with: {
          // Assuming relation exists, if not we join manually
        }
      });
      
      if (!result) {
        return NextResponse.json(apiFail('BACKUP_NOT_FOUND', 'Backup not found'), { status: 404 });
      }

      // Manual join if needed for tenant info
      const tenant = await db.query.tenants.findFirst({
        where: eq(tenants.id, result.tenantId!)
      });

      return NextResponse.json({ 
        backup: { 
          ...result, 
          tenant_name: tenant?.name, 
          tenant_slug: tenant?.slug 
        } 
      });
    }

    return NextResponse.json(apiFail('MISSING_TENANTID_OR_LISTBACKUPS_PARAMETER', 'Missing tenantId or listBackups parameter'), { status: 400 });
  } catch (err: unknown) {
    void logError({ error: err, context: 'admin/tenant-restore GET' });
    return apiError(err instanceof Error ? err : new Error(String(err)));
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  const ctx = await requireAuth(req);
  if (ctx instanceof NextResponse) return ctx;
  if (!ctx.isSuperAdmin) {
    return NextResponse.json(apiFail('SUPER_ADMIN_ONLY', 'Super admin only'), { status: 403 });
  }

  try {
    const body = await readJsonBody(req);
    const validated = validateBody(backupSchema, body);
    if (validated instanceof NextResponse) return validated;
    const { tenantId, includeTables, backupNote } = validated.data;

    // Verify tenant exists
    const tenant = await db.query.tenants.findFirst({
      where: eq(tenants.id, tenantId)
    });
    
    if (!tenant) {
      return NextResponse.json(apiFail('TENANT_NOT_FOUND', 'Tenant not found'), { status: 404 });
    }

    // Create backup record
    const [backupRecord] = await db.insert(tenantBackupRecords)
      .values({
        tenantId,
        status: 'running',
        initiatedBy: ctx.userId,
        backupNote: backupNote || null,
        includeTables: includeTables || null,
      })
      .returning();

    if (!backupRecord) {
      return NextResponse.json(apiFail('FAILED_TO_CREATE_BACKUP_RECORD', 'Failed to create backup record'), { status: 500 });
    }

    // Start async backup
    performTenantBackup(backupRecord.id, tenantId, includeTables).catch((err) => {
      void logError({ error: err, context: 'admin/tenant-restore backup task', tenantId, metadata: { backupId: backupRecord.id } });
    });

    return NextResponse.json({
      message: 'Backup started',
      backupId: backupRecord.id,
      tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug },
    });
  } catch (err: unknown) {
    void logError({ error: err, context: 'admin/tenant-restore POST' });
    return apiError(err instanceof Error ? err : new Error(String(err)));
  }
});

export const PUT = withApiRoute(async (req: NextRequest) => {
  const ctx = await requireAuth(req);
  if (ctx instanceof NextResponse) return ctx;
  if (!ctx.isSuperAdmin) {
    return NextResponse.json(apiFail('SUPER_ADMIN_ONLY', 'Super admin only'), { status: 403 });
  }

  try {
    const body = await readJsonBody(req);
    const validated = validateBody(restoreSchema, body);
    if (validated instanceof NextResponse) return validated;
    const { backupId, tenantId, restoreOptions } = validated.data;

    if (!backupId && !tenantId) {
      return NextResponse.json(apiFail('BACKUPID_OR_TENANTID_IS_REQUIRED', 'backupId or tenantId is required'), { status: 400 });
    }

    // If backupId provided, restore from that specific backup
    if (backupId) {
      const backup = await db.query.tenantBackupRecords.findFirst({
        where: and(eq(tenantBackupRecords.id, backupId), eq(tenantBackupRecords.status, 'completed'))
      });

      if (!backup) {
        return NextResponse.json(apiFail('BACKUP_NOT_FOUND_OR_NOT_COMPLETED', 'Backup not found or not completed'), { status: 404 });
      }

      const targetTenantId = backup.tenantId!;

      // Verify tenant still exists
      const tenant = await db.query.tenants.findFirst({
        where: eq(tenants.id, targetTenantId)
      });
      
      if (!tenant) {
        return NextResponse.json(apiFail('TENANT_NO_LONGER_EXISTS', 'Tenant no longer exists'), { status: 404 });
      }

      // Start async restore under the per-tenant lock (409 if one is running)
      const started = await startTenantRestore(backupId, targetTenantId, restoreOptions || {}, ctx.userId);
      if (started instanceof NextResponse) return started;

      return NextResponse.json({
        message: 'Restore started',
        restoreId: started.id,
        tenant,
      });
    }

    // If tenantId provided, restore from latest backup
    if (tenantId) {
      const latestBackup = await db.query.tenantBackupRecords.findFirst({
        where: and(eq(tenantBackupRecords.tenantId, tenantId), eq(tenantBackupRecords.status, 'completed')),
        orderBy: [desc(tenantBackupRecords.createdAt)]
      });

      if (!latestBackup) {
        return NextResponse.json(apiFail('NO_COMPLETED_BACKUP_FOUND_FOR_THIS_TENANT', 'No completed backup found for this tenant'), { status: 404 });
      }

      const tenant = await db.query.tenants.findFirst({
        where: eq(tenants.id, tenantId)
      });

      if (!tenant) {
        return NextResponse.json(apiFail('TENANT_NOT_FOUND', 'Tenant not found'), { status: 404 });
      }

      const started = await startTenantRestore(latestBackup.id, tenantId, restoreOptions || {}, ctx.userId);
      if (started instanceof NextResponse) return started;

      return NextResponse.json({
        message: 'Restore started from latest backup',
        restoreId: started.id,
        tenant,
      });
    }

    return NextResponse.json(apiFail('INVALID_REQUEST', 'Invalid request'), { status: 400 });
  } catch (err: unknown) {
    void logError({ error: err, context: 'admin/tenant-restore PUT' });
    return apiError(err instanceof Error ? err : new Error(String(err)));
  }
});

export const DELETE = withApiRoute(async (req: NextRequest) => {
  const ctx = await requireAuth(req);
  if (ctx instanceof NextResponse) return ctx;
  if (!ctx.isSuperAdmin) {
    return NextResponse.json(apiFail('SUPER_ADMIN_ONLY', 'Super admin only'), { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const backupId = searchParams.get('backupId');

  if (!backupId) {
    return NextResponse.json(apiFail('BACKUPID_IS_REQUIRED', 'backupId is required'), { status: 400 });
  }

  try {
    const [deleted] = await db.delete(tenantBackupRecords)
      .where(eq(tenantBackupRecords.id, backupId))
      .returning();

    if (!deleted) {
      return NextResponse.json(apiFail('BACKUP_NOT_FOUND', 'Backup not found'), { status: 404 });
    }

    return NextResponse.json({ message: 'Backup deleted', backupId });
  } catch (err: unknown) {
    void logError({ error: err, context: 'admin/tenant-restore DELETE' });
    return apiError(err instanceof Error ? err : new Error(String(err)));
  }
});

// ── Background Backup Function ──────────────────────────────────────────────

async function performTenantBackup(backupId: string, tenantId: string, includeTables?: string[]) {
  const startTime = Date.now();

  try {
    const exporter = new TenantDataExporter(tenantId);
    const result = await exporter.exportAll(includeTables);

    const duration = Date.now() - startTime;

    await db.update(tenantBackupRecords)
      .set({
        status: 'completed',
        dataSize: result.dataSize,
        tableCount: result.tableCount,
        recordCount: result.totalRecords,
        backupData: result.tables,
        durationMs: duration,
        completedAt: new Date(),
      })
      .where(and(eq(tenantBackupRecords.id, backupId), eq(tenantBackupRecords.status, 'running'))); // #3407

  } catch (err: unknown) {
    const duration = Date.now() - startTime;
    const errorMessage = err instanceof Error ? err.message : String(err);
    await db.update(tenantBackupRecords)
      .set({
        status: 'failed',
        errorMessage,
        durationMs: duration,
        completedAt: new Date(),
      })
      .where(and(eq(tenantBackupRecords.id, backupId), eq(tenantBackupRecords.status, 'running'))); // #3407
    throw err;
  }
}

// ── Background Restore Function ─────────────────────────────────────────────

/**
 * Acquire the per-tenant restore lock, then create the restore record and
 * start the background wipe+import while holding it (#2225).
 *
 * Returns a 409 response when another restore for the same tenant already
 * holds the lock — concurrent restores must never interleave, because two
 * delete+import passes double-insert and can corrupt the recovery itself.
 * The lock is carried into `runTenantRestore` and released in its finally.
 */
async function startTenantRestore(
  backupId: string,
  tenantId: string,
  options: Record<string, unknown>,
  userId: string,
): Promise<Awaited<ReturnType<typeof performTenantRestore>> | NextResponse> {
  const lock = await acquireTenantRestoreLock(tenantId);
  if (!lock) {
    return NextResponse.json(
      { error: 'A restore is already running for this tenant', code: 'restore_in_progress' },
      { status: 409 },
    );
  }
  try {
    return await performTenantRestore(backupId, tenantId, options, userId, lock);
  } catch (err) {
    // The background restore never started — release here instead of its finally.
    await releaseTenantRestoreLock(lock);
    throw err;
  }
}

async function performTenantRestore(
  backupId: string,
  tenantId: string,
  options: Record<string, unknown>,
  userId: string,
  lock: TenantRestoreLock,
) {
  // Create restore record
  const [restoreRecord] = await db.insert(tenantRestoreRecords)
    .values({
      backupId,
      tenantId,
      status: 'running',
      restoreOptions: options,
      initiatedBy: userId,
    })
    .returning();

  if (!restoreRecord) {
    throw new Error('Failed to create restore record');
  }

  // Run restore in background; the per-tenant lock is released when it ends.
  runTenantRestore(restoreRecord.id, backupId, tenantId, options, lock).catch((err) => {
    void logError({ error: err, context: 'admin/tenant-restore restore task', tenantId, metadata: { restoreId: restoreRecord.id } });
  });

  return restoreRecord;
}

async function runTenantRestore(
  restoreId: string,
  backupId: string,
  tenantId: string,
  options: { deleteExisting?: boolean; skipTables?: string[] } = {},
  lock: TenantRestoreLock,
) {
  const startTime = Date.now();
  const { deleteExisting = false, skipTables = [] } = options;

  try {
    // Get backup data
    const backup = await db.query.tenantBackupRecords.findFirst({
      where: and(eq(tenantBackupRecords.id, backupId), eq(tenantBackupRecords.status, 'completed'))
    });

    if (!backup || !backup.backupData) {
      throw new Error('Backup not found or not completed');
    }

    const tables = backup.backupData as Record<string, { columns: string[]; rows: Record<string, unknown>[]; }>;

    const importer = new TenantDataImporter(tenantId);

    // #2225: wipe + import run in ONE transaction (with a transaction-scoped
    // advisory lock as a second guard). Any failure rolls the whole thing
    // back, so the tenant's existing data is still fully present when the
    // restore reports 'failed' — previously the committed delete + failed
    // import left the tenant wiped.
    const result = await importer.restore(tables, { deleteExisting, skipTables });

    const duration = Date.now() - startTime;

    await db.update(tenantRestoreRecords)
      .set({
        status: 'completed',
        tablesRestored: result.tablesRestored,
        recordsRestored: result.recordsRestored,
        durationMs: duration,
        completedAt: new Date(),
      })
      .where(and(eq(tenantRestoreRecords.id, restoreId), eq(tenantRestoreRecords.status, 'running'))); // #3407

  } catch (err: unknown) {
    const duration = Date.now() - startTime;
    const errorMessage = err instanceof Error ? err.message : String(err);
    await db.update(tenantRestoreRecords)
      .set({
        status: 'failed',
        errorMessage,
        durationMs: duration,
        completedAt: new Date(),
      })
      .where(and(eq(tenantRestoreRecords.id, restoreId), eq(tenantRestoreRecords.status, 'running'))); // #3407
    throw err;
  } finally {
    // Always hand the tenant back: release the session-level advisory lock
    // and the dedicated pooled connection it lives on.
    await releaseTenantRestoreLock(lock);
  }
}
