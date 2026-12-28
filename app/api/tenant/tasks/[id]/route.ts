/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm, can } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateTaskSchema } from '@/lib/api/schemas';
import { isEntityId } from '@/lib/id';
import { envelope } from '@/lib/api/response-envelope';
import { db } from '@/drizzle/db';
import { tasks } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { fireWebhooks } from '@/lib/webhooks';
import { logError } from '@/lib/errors-server';
import { createNotification } from '@/lib/notifications';
import { withConcurrencyGuard } from '@/lib/concurrency';
import { updatedAtMs } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { enforceFieldRead, enforceFieldWrite, attachStrippedFields } from '@/lib/rbac/enforce';
import { hasRecordGrant } from '@/lib/rbac/record-scope';
import { stageTaskPatchResponse } from '@/lib/rbac/approval-producer';
import { apiFail } from '@/lib/api/api-envelope';

/**
 * #2289: GET /api/tenant/tasks/[id] answered 405 — the detail read was missing
 * while PATCH/DELETE on the same path worked, so clients had to fetch the
 * whole list to resolve one task. Mirrors the sibling [id] GETs (contacts,
 * deals, quotes): tenant-scoped single row in the canonical `{ data }`
 * envelope (lib/api/response-envelope), and the same ownership rule the
 * PATCH/DELETE handlers below apply — without `tasks.view_all` a user only
 * sees tasks assigned to or created by them, answered 404 (not 403) so the
 * endpoint does not confirm the row exists in their tenant.
 */
export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tasks.view');
    if (deny) return deny;

    const id = (await params).id;
    if (!isEntityId(id)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    const [row] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.tenantId, ctx.tenantId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    if (!can(ctx, 'tasks.view_all')) {
      const isOwner = row.assignedTo === ctx.userId || row.createdBy === ctx.userId;
      if (!isOwner && !(await hasRecordGrant(ctx, 'tasks', row.id, 'read'))) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }
    }

    // #2597 A2: project the detail response through the read restrictions.
    const [projected] = await enforceFieldRead(ctx, 'tasks', [row]);
    // #5061: enforceFieldRead does not drop the tenant key.
    const { tenantId: _tenantId, ...safeProjected } = projected as typeof projected & { tenantId?: string };
    return NextResponse.json(envelope(safeProjected));

  } catch (err) {
    void logError({ error: err, context: 'tenant/tasks/[id] GET' });
    return apiError(err);
  }
});

 
 
export const PATCH = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'tasks', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tasks.edit');
    if (deny) return deny;

    const id = (await params).id;
    const rawBody = await readJsonBody(req);
    // #2597 A2: drop keys the role may not write (STRIP, not 403) before the column map.
    // Synthetic concurrency keys (_version/updated_at) are unrestricted and survive.
    const { body, stripped } = await enforceFieldWrite(ctx, 'tasks', rawBody);
    const validated = validateBody(updateTaskSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const [existing] = await db
      .select({ id: tasks.id, status: tasks.status, assignedTo: tasks.assignedTo, createdBy: tasks.createdBy, updatedAt: tasks.updatedAt })
      .from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.tenantId, ctx.tenantId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // RBAC: if user lacks view_all, allow own tasks and explicit write grants
    if (!can(ctx, 'tasks.view_all')) {
      const isOwner = existing.assignedTo === ctx.userId || existing.createdBy === ctx.userId;
      if (!isOwner && !(await hasRecordGrant(ctx, 'tasks', existing.id, 'write'))) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }
    }

    // #2597 A3 producer: a rule-matched edit is staged, not applied.
    const staged = await stageTaskPatchResponse(
      ctx, id, { ...existing, ...v }, v, existing.updatedAt!,
    );
    if (staged) return staged;

    const clientVersion = body?._version ?? body?.updated_at;

 
 
    const updateData: Partial<typeof tasks.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (v.title !== undefined) updateData.title = v.title;
    if (v.description !== undefined) updateData.description = v.description;
    if (v.due_date !== undefined) updateData.dueDate = v.due_date ? new Date(v.due_date) : null;
    if (v.priority !== undefined) updateData.priority = v.priority;
    if (v.contact_id !== undefined) updateData.contactId = v.contact_id;
    if (v.deal_id !== undefined) updateData.dealId = v.deal_id;
    if (v.assigned_to !== undefined) updateData.assignedTo = v.assigned_to;
    if (v.status !== undefined) updateData.status = v.status;
    
    if (body.completed === true) {
      updateData.status = 'completed';
      updateData.completed = true;
      updateData.completedAt = new Date();
    } else if (body.completed === false) {
      updateData.status = 'pending';
      updateData.completed = false;
      updateData.completedAt = null;
    }

    // #3407 — a status write is a transition, not an assignment. Read the
    // from-state above and claim it in the UPDATE's WHERE so a concurrent
    // status change between the read and the write matches zero rows and
    // `withConcurrencyGuard` answers 409 instead of silently stomping it.
    // `completed` is a status write too: true sets 'completed', false 'pending'.
    const claimsStatus = v.status !== undefined || body.completed !== undefined;

    const [row] = await withConcurrencyGuard(
      () => {
        const whereConditions = [eq(tasks.id, id), eq(tasks.tenantId, ctx.tenantId), isNull(tasks.deletedAt)];
        if (claimsStatus) {
          whereConditions.push(eq(tasks.status, existing.status));
        }
        if (clientVersion) {
          whereConditions.push(updatedAtMs(tasks, existing.updatedAt!));
        }
        return db.update(tasks)
          .set(updateData)
          .where(and(...whereConditions))
          .returning();
      },
      'Task',
      existing.updatedAt!,
    );

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    if (body.completed === true) {
      await logAudit({ 
        tenantId: ctx.tenantId, 
        userId: ctx.userId, 
        action: 'complete', 
        entityType: 'task', 
        entityId: id 
      });
      if (row.createdBy && row.createdBy !== ctx.userId) {
        createNotification({
          userId: row.createdBy,
          tenantId: ctx.tenantId,
          type: 'task_assigned',
          title: `Task completed: ${row.title}`,
          entity_type: 'task',
          link: `/tenant/tasks/${row.id}`,
        }).catch((err) => logError({ error: err, context: 'tenant/tasks/:id async side-effect' }));
      }
      fireWebhooks(ctx.tenantId, 'task.completed', { id }).catch((err) => logError({ error: err, context: 'tenant/tasks/:id fireWebhooks task.completed' }));
    }

    // #4753: task.completed is offered in the automation builder. Fire it on
    // the transition, whichever field wrote the completed status.
    if (existing.status !== 'completed' && row.status === 'completed') {
      try {
        const { scheduleAutomations } = await import('@/lib/automation/schedule');
        scheduleAutomations({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          event: 'task.completed',
          contactId: row.contactId ?? undefined,
          dealId: row.dealId ?? undefined,
          data: { ...row },
        }).catch((err) => { void logError({ error: err, context: 'tenant/tasks/[id] task.completed automation' }); });
      } catch (e) {
        await logError({ error: e, context: 'tenant/tasks/[id] automation import' });
      }
    }

    // #2597 A2: project the updated task through the read restrictions.
    const [projected] = await enforceFieldRead(ctx, 'tasks', [row]);
    // #5061: enforceFieldRead does not drop the tenant key.
    const { tenantId: _ptid, ...safeProjected } = projected as typeof projected & { tenantId?: string };
    return attachStrippedFields(NextResponse.json({ data: safeProjected }), stripped);
 
 
  } catch (err) { 
    void logError({ error: err, context: 'tenant/tasks/[id] PATCH' });
    return apiError(err); 
  }
});

 
 
export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'tasks', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tasks.delete');
    if (deny) return deny;

    const id = (await params).id;

    // RBAC: if user lacks view_all, only allow deleting own tasks
    if (!can(ctx, 'tasks.view_all')) {
      const [existing] = await db
        .select({ assignedTo: tasks.assignedTo, createdBy: tasks.createdBy })
        .from(tasks)
        .where(and(eq(tasks.id, id), eq(tasks.tenantId, ctx.tenantId), isNull(tasks.deletedAt)))
        .limit(1);

      if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      const isOwner = existing.assignedTo === ctx.userId || existing.createdBy === ctx.userId;
      if (!isOwner && !(await hasRecordGrant(ctx, 'tasks', id, 'admin'))) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }
    }

    const [row] = await db.update(tasks)
      .set({ 
        deletedAt: new Date(),
        deletedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(and(
        eq(tasks.id, id),
        eq(tasks.tenantId, ctx.tenantId),
        isNull(tasks.deletedAt)
      ))
      .returning({ id: tasks.id });

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    fireWebhooks(ctx.tenantId, 'task.deleted', { id }).catch((err) => logError({ error: err, context: 'tenant/tasks/:id fireWebhooks task.deleted' }));

    return NextResponse.json({ ok: true, message: 'Moved to trash. Restore within 30 days.' });
 
 
  } catch (err) { 
    void logError({ error: err, context: 'tenant/tasks/[id] DELETE' });
    return apiError(err); 
  }
});
