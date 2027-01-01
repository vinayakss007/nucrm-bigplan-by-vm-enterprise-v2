/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/v1/tasks/[id] - Get task by ID
 * PUT /api/v1/tasks/[id] - Update task
 * DELETE /api/v1/tasks/[id] - Delete task
 */

import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/validate';
import { db } from '@/drizzle/db';
import { tasks, contacts, users } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { requireAuth } from '@/lib/auth/require-auth';
import { requireApiKeyScope } from '@/lib/auth/api-key';
import { requirePerm } from '@/lib/auth/middleware';
import { ownedRecordAccessible, resolveRecordActor } from '@/lib/api/record-access';
import { handleError, NotFoundError, ValidationError } from '@/lib/errors';
import { devLogger } from '@/lib/dev-logger';
import { withApiRoute } from '@/lib/api/with-api-route';
import { updatedAtMs } from '@/lib/api/concurrency';
import { InvalidExpectedUpdatedAtError, withConcurrencyGuard } from '@/lib/concurrency';
import { parseV1Write, refOrNull } from '@/lib/api/v1-write';
import { v1UpdateTaskSchema } from '@/lib/api/schemas/v1';
import { attachStrippedFields, enforceFieldRead } from '@/lib/rbac/enforce';

export const GET = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: an `ak_` key must actually carry the deals:read scope.
    const scopeDenied = requireApiKeyScope(ctx, 'tasks:read');
    if (scopeDenied) return scopeDenied;

    const { id } = await params;
    // finder4 #1: the role and owner rules of GET /api/tenant/tasks/[id].
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'tasks.view');
    if (denied) return denied;
    if (!(await ownedRecordAccessible(actor, 'tasks', tasks, id, 'read'))) {
      throw new NotFoundError('Task');
    }

    const [task] = await db.select({
      id: tasks.id,
      title: tasks.title,
      description: tasks.description,
      priority: tasks.priority,
      status: tasks.status,
      due_date: tasks.dueDate,
      completed: tasks.completed,
      completed_at: tasks.completedAt,
      contact_id: tasks.contactId,
      deal_id: tasks.dealId,
      assigned_to: tasks.assignedTo,
      created_at: tasks.createdAt,
      updated_at: tasks.updatedAt,
      // Joined fields
      first_name: contacts.firstName,
      last_name: contacts.lastName,
      assigned_name: users.fullName,
    })
    .from(tasks)
    .leftJoin(contacts, eq(contacts.id, tasks.contactId))
    .leftJoin(users, eq(users.id, tasks.assignedTo))
    .where(and(
      eq(tasks.id, id),
      eq(tasks.tenantId, ctx.tenantId),
      sql`${tasks.deletedAt} IS NULL`
    ))
    .limit(1);

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    const [projected] = await enforceFieldRead(actor, 'tasks', [task]);
    return NextResponse.json({ data: projected });
  } catch (error) {
    devLogger.error(error as Error, 'GET /api/v1/tasks/[id]');
    return handleError(error);
  }
});

export const PUT = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the deals:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'tasks:write');
    if (scopeDenied) return scopeDenied;

    const { id } = await params;
    // finder4 #1: the role and owner rules of PATCH /api/tenant/tasks/[id].
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'tasks.edit');
    if (denied) return denied;
    if (!(await ownedRecordAccessible(actor, 'tasks', tasks, id, 'write'))) {
      throw new NotFoundError('Task');
    }
    const rawBody = await readJsonBody(request);
    // H1: Zod plus field-level write permissions, as PATCH /api/tenant/tasks/[id].
    const parsed = await parseV1Write(actor, 'tasks', rawBody, v1UpdateTaskSchema);
    if (parsed instanceof NextResponse) return parsed;
    const { data: body, stripped } = parsed;
    const updateFields: Partial<typeof tasks.$inferInsert> = {};

    if (body.title !== undefined) updateFields.title = body.title;
    if (body.description !== undefined) updateFields.description = body.description;
    if (body.priority !== undefined) updateFields.priority = body.priority;
    if (body.due_date !== undefined) updateFields.dueDate = body.due_date ? new Date(body.due_date) : null;
    if (body.contact_id !== undefined) updateFields.contactId = refOrNull(body.contact_id);
    if (body.deal_id !== undefined) updateFields.dealId = refOrNull(body.deal_id);
    if (body.assigned_to !== undefined) updateFields.assignedTo = refOrNull(body.assigned_to);
    if (body.completed !== undefined) {
      updateFields.completed = body.completed;
      if (body.completed) {
        updateFields.completedAt = new Date();
        updateFields.status = 'completed';
      } else {
        updateFields.completedAt = null;
        updateFields.status = 'pending';
      }
    }

    if (Object.keys(updateFields).length === 0) {
      throw new ValidationError('No valid fields to update');
    }

    const rawExpectedUpdatedAt = rawBody?.expectedUpdatedAt ?? rawBody?.expected_updated_at;
    if (rawExpectedUpdatedAt !== undefined && rawExpectedUpdatedAt !== null && typeof rawExpectedUpdatedAt !== 'string') {
      throw new InvalidExpectedUpdatedAtError();
    }
    const expectedUpdatedAt = rawExpectedUpdatedAt as string | undefined;

    const conditions = [
      eq(tasks.id, id),
      eq(tasks.tenantId, ctx.tenantId),
      sql`${tasks.deletedAt} IS NULL`,
    ];
    const runUpdate = () => {
      const updateConditions = [...conditions];
      if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null) {
        updateConditions.push(updatedAtMs(tasks, expectedUpdatedAt));
      }
      return db.update(tasks)
        .set({
          ...updateFields,
          updatedAt: new Date(),
          updatedBy: ctx.userId,
        })
        .where(and(...updateConditions))
        .returning();
    };

    const [result] = expectedUpdatedAt === undefined || expectedUpdatedAt === null
      ? await runUpdate()
      : await withConcurrencyGuard(runUpdate, 'Task', expectedUpdatedAt);

    if (!result) {
      throw new NotFoundError('Task not found');
    }

    // Map to snake_case for response
    const responseData = {
      id: result.id,
      title: result.title,
      description: result.description,
      priority: result.priority,
      status: result.status,
      due_date: result.dueDate,
      completed: result.completed,
      completed_at: result.completedAt,
      contact_id: result.contactId,
      deal_id: result.dealId,
      assigned_to: result.assignedTo,
      updated_at: result.updatedAt,
    };

    devLogger.request('PUT', '/api/v1/tasks/[id]', 200, 0, undefined, ctx.userId);

    const [projected] = await enforceFieldRead(actor, 'tasks', [responseData]);
    return attachStrippedFields(NextResponse.json({ data: projected }), stripped);
  } catch (error) {
    devLogger.error(error as Error, 'PUT /api/v1/tasks/[id]');
    return handleError(error);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the deals:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'tasks:write');
    if (scopeDenied) return scopeDenied;

    const { id } = await params;
    // finder4 #1: the role and owner rules of DELETE /api/tenant/tasks/[id].
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'tasks.delete');
    if (denied) return denied;
    if (!(await ownedRecordAccessible(actor, 'tasks', tasks, id, 'admin'))) {
      throw new NotFoundError('Task');
    }

    const [deleted] = await db.update(tasks)
      .set({ 
        deletedAt: new Date(),
        deletedBy: ctx.userId
      })
      .where(and(
        eq(tasks.id, id),
        eq(tasks.tenantId, ctx.tenantId),
        sql`${tasks.deletedAt} IS NULL`
      ))
      .returning({ id: tasks.id });

    if (!deleted) {
      throw new NotFoundError('Task not found');
    }

    devLogger.request('DELETE', '/api/v1/tasks/[id]', 200, 0, undefined, ctx.userId);

    return NextResponse.json({ ok: true, message: 'Task deleted' });
  } catch (error) {
    devLogger.error(error as Error, 'DELETE /api/v1/tasks/[id]');
    return handleError(error);
  }
});
