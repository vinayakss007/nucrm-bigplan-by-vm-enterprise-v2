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
import { selectiveRestoreLogs, selectiveRestoreAuditLog, superAdminBackups } from '@/drizzle/schema';
import { eq, and, inArray } from 'drizzle-orm';
import { existsSync } from 'fs';
import { executeSelectiveRestore, validateTenant, createPreRestoreSnapshot } from '@/lib/restore/restore-executor';
import { logSuperAdminAction } from '@/lib/audit/super-admin';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { logger } from '@/lib/logger';


const executeRestoreSchema = z.object({
  backup_id: z.string().min(1),
  tenant_id: z.string().min(1),
  tables: z.array(z.string()).min(1),
  restore_mode: z.enum(['insert_only', 'upsert', 'replace']),
  confirm_restore: z.boolean().optional(),
  user_id: z.string().optional(),
  contact_id: z.string().optional(),
});

/**
 * POST: Execute selective restore with SSE streaming
 * Streams progress updates to the client
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) {
      return NextResponse.json({ error: 'Super admin access required' }, { status: 403 });
    }

    const limited = await rateLimitMutating(request, 'selectiveRestore', 'post');
    if (limited) return limited;

    const body = await readJsonBody(request);
    const validated = validateBody(executeRestoreSchema, body);
    if (validated instanceof NextResponse) return validated;
    const { backup_id, tenant_id, tables, restore_mode, confirm_restore, user_id, contact_id } = validated.data;

    if (restore_mode === 'replace' && !confirm_restore) {
      return NextResponse.json({
        error: 'Set confirm_restore: true for REPLACE mode. This will delete existing data.',
        warning: true,
      }, { status: 400 });
    }

    // Validate tenant
    const tenantValidation = await validateTenant(tenant_id);
    if (!tenantValidation.valid) {
      return NextResponse.json({
        error: `Invalid tenant: ${tenantValidation.error}`,
      }, { status: 400 });
    }

    // Log restore filter if user-specific
    if (user_id || contact_id) {
      logger.info(`[Selective Restore] User-specific restore: user_id=${user_id}, contact_id=${contact_id}`);
    }

    // Get backup file
    const [backup] = await db
      .select({ storagePath: superAdminBackups.storagePath, backupName: superAdminBackups.backupName })
      .from(superAdminBackups)
      .where(eq(superAdminBackups.id, backup_id))
      .limit(1);

    if (!backup || !backup.storagePath || !existsSync(backup.storagePath)) {
      return NextResponse.json({ error: 'Backup file not found' }, { status: 404 });
    }

    // Create restore log entry
    const [restoreLog] = await db
      .insert(selectiveRestoreLogs)
      .values({
        backupId: backup_id,
        tenantId: tenant_id,
        action: 'execute',
        status: 'pending',
      })
      .returning({ id: selectiveRestoreLogs.id });

    if (!restoreLog) {
      return NextResponse.json({ error: 'Failed to create restore log' }, { status: 500 });
    }

    // Create audit log entry
    await createAuditLog({
      restore_log_id: restoreLog.id,
      tenant_id,
      action: 'execute',
      performed_by: ctx.userId,
      performed_by_email: (ctx as { user?: { email?: string } }).user?.email,
      details: { backup_id, tables, restore_mode },
      ip_address: request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip'),
      user_agent: request.headers.get('user-agent'),
    });

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
 
 
        const sendEvent = (event: string, data: unknown) => {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        };

        try {
          sendEvent('progress', {
            step: 'snapshot',
            status: 'running',
            message: 'Creating pre-restore snapshot...',
          });

          const snapshotId = await createPreRestoreSnapshot(tenant_id, tables);

          // Update restore log
          await db
            .update(selectiveRestoreLogs)
            .set({ 
              status: 'running', 
              startedAt: new Date() 
            })
            // #3407: claim the loaded from-state so a concurrent write cannot
            // be overwritten by a stale progress update.
            .where(and(eq(selectiveRestoreLogs.id, restoreLog.id), eq(selectiveRestoreLogs.status, 'pending')));

          sendEvent('progress', {
            step: 'snapshot',
            status: 'completed',
            message: 'Snapshot created successfully',
            snapshot_id: snapshotId,
          });

          sendEvent('progress', {
            step: 'restoring',
            status: 'running',
            message: 'Starting selective restore...',
          });

          const result = await executeSelectiveRestore(
            {
              backupFilePath: backup.storagePath!,
              tenantId: tenant_id,
              tables,
              restoreMode: restore_mode,
              performedBy: ctx.userId,
              userId: user_id,
            },
            (progress) => {
              sendEvent('progress', progress);
            }
          );

          await db
            .update(selectiveRestoreLogs)
            .set({ 
              status: result.success ? 'completed' : 'failed',
              completedAt: new Date(),
              errorMessage: result.error || null,
            })
            .where(and(eq(selectiveRestoreLogs.id, restoreLog.id), eq(selectiveRestoreLogs.status, 'running')));

          if (result.success) {
            sendEvent('complete', {
              success: true,
              records_affected: result.recordsAffected,
              records_per_table: result.recordsPerTable,
              duration_ms: result.durationMs,
            });

            await logSuperAdminAction({
              adminId: ctx.userId,
              adminEmail: ctx.user?.email || "",
              action: 'restore.executed',
              targetType: 'tenant',
              targetId: tenant_id,
              metadata: {
                backup_id,
                tables,
                restore_mode,
                recordsAffected: result.recordsAffected,
                durationMs: result.durationMs,
              },
            });
          } else {
            sendEvent('error', {
              success: false,
              error: result.error,
              message: 'Restore failed. Data has been rolled back to pre-restore state.',
            });

            await logSuperAdminAction({
              adminId: ctx.userId,
              adminEmail: ctx.user?.email || "",
              action: 'restore.executed',
              targetType: 'tenant',
              targetId: tenant_id,
              metadata: { backup_id, tables, restore_mode, failed: true, error: result.error },
            });
          }

 
 
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          await logError({
            error: err,
            context: 'selective-restore/execute stream',
            userId: ctx.userId,
            metadata: { restoreLogId: restoreLog.id, tenantId: tenant_id, backup_id, tables, restore_mode },
          });

          await db
            .update(selectiveRestoreLogs)
            .set({ 
              status: 'failed', 
              errorMessage, 
              completedAt: new Date() 
            })
            .where(and(eq(selectiveRestoreLogs.id, restoreLog.id), inArray(selectiveRestoreLogs.status, ['pending', 'running'])));

          sendEvent('error', {
            success: false,
            error: "Internal server error",
          });
        }

        controller.close();
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });

 
 
  } catch (err) {
    await logError({ error: err, context: 'selective-restore/execute POST', requestMethod: 'POST' });
    return apiError(err);
  }
});

interface AuditLogParams {
  restore_log_id: string;
  tenant_id: string;
  action: string;
  performed_by: string;
  performed_by_email?: string;
 
 
  details?: Record<string, unknown>;
  ip_address?: string | null;
  user_agent?: string | null;
}

async function createAuditLog(params: AuditLogParams) {
  try {
    await db.insert(selectiveRestoreAuditLog).values({
      tenantId: params.tenant_id,
      action: params.action,
      // The table has no columns for the restore link or the request context — it is
      // (tenantId, action, tableName, recordId, oldData, newData, performedBy, performedAt) and
      // nothing else — so they ride in the details envelope instead of being dropped. Promoting
      // them to real columns needs a migration. PP-044.
      oldData: {
        ...params.details,
        restore_log_id: params.restore_log_id,
        performed_by_email: params.performed_by_email,
        ip_address: params.ip_address,
        user_agent: params.user_agent,
      },
      performedBy: params.performed_by,
      performedAt: new Date(),
    });
  } catch (err) {
    await logError({
      error: err,
      context: 'selective-restore/execute createAuditLog',
      userId: params.performed_by,
      metadata: { restoreLogId: params.restore_log_id, tenantId: params.tenant_id, action: params.action },
    });
  }
}
