/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/v1/tasks - List tasks
 * POST /api/v1/tasks - Create task
 */

import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/validate';
import { db } from '@/drizzle/db';
import { tasks, contacts, users } from '@/drizzle/schema';
import { eq, and, sql, desc, count, asc } from 'drizzle-orm';
import { requireAuth } from '@/lib/auth/require-auth';
import { requireApiKeyScope } from '@/lib/auth/api-key';
import { requirePerm } from '@/lib/auth/middleware';
import { ownerListScope, resolveRecordActor } from '@/lib/api/record-access';
import { limiters } from '@/lib/rate-limit';
import { handleError } from '@/lib/errors';
import { devLogger } from '@/lib/dev-logger';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseV1Write, refOrNull } from '@/lib/api/v1-write';
import { v1CreateTaskSchema } from '@/lib/api/schemas/v1';
import { attachStrippedFields, enforceFieldRead } from '@/lib/rbac/enforce';
import { parseLimitOffset } from '@/lib/api/query-params';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: an `ak_` key must actually carry the deals:read scope.
    const scopeDenied = requireApiKeyScope(ctx, 'tasks:read');
    if (scopeDenied) return scopeDenied;
    // finder4 #1: the role and owner rules of GET /api/tenant/tasks.
    // Like that route, no `tasks.view` gate: everyone lists their own rows.
    const actor = await resolveRecordActor(ctx);
    const scope = await ownerListScope(actor, 'tasks', tasks);

    const rateCheck = await limiters.contacts.check(`tasks:${ctx.tenantId}`);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded', code: 'RATE_LIMIT_EXCEEDED' },
        { status: 429, headers: { 'Retry-After': String(rateCheck.reset) } }
      );
    }

    const { searchParams } = new URL(request.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });
    const status = searchParams.get('status') || '';
    const priority = searchParams.get('priority') || '';

    const whereClauses = [
      eq(tasks.tenantId, ctx.tenantId),
      sql`${tasks.deletedAt} IS NULL`
    ];
    if (scope) whereClauses.push(scope);

    if (status) {
      whereClauses.push(eq(tasks.completed, status === 'completed'));
    }

    if (priority) {
      whereClauses.push(eq(tasks.priority, priority));
    }

    const [results, totalCount] = await Promise.all([
      db.select({
        id: tasks.id,
        title: tasks.title,
        description: tasks.description,
        priority: tasks.priority,
        status: tasks.status,
        completed: tasks.completed,
        due_date: tasks.dueDate,
        created_at: tasks.createdAt,
        assigned_to: tasks.assignedTo,
        // Joined fields
        first_name: contacts.firstName,
        last_name: contacts.lastName,
        assigned_name: users.fullName,
      })
      .from(tasks)
      .leftJoin(contacts, eq(contacts.id, tasks.contactId))
      .leftJoin(users, eq(users.id, tasks.assignedTo))
      .where(and(...whereClauses))
      .orderBy(asc(tasks.dueDate), desc(tasks.createdAt))
      .limit(limit)
      .offset(offset),

      db.select({ total: count() })
        .from(tasks)
        .where(and(eq(tasks.tenantId, ctx.tenantId), sql`${tasks.deletedAt} IS NULL`, scope))
        .then(rows => rows?.[0]?.total ?? 0)
    ]);

    devLogger.request('GET', '/api/v1/tasks', 200, 0, undefined, ctx.userId);

    return NextResponse.json({
      data: await enforceFieldRead(actor, 'tasks', results),
      pagination: {
        total: totalCount,
        limit,
        offset,
        hasMore: totalCount > offset + limit,
      },
    });
  } catch (error) {
    devLogger.error(error as Error, 'GET /api/v1/tasks');
    return handleError(error);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the deals:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'tasks:write');
    if (scopeDenied) return scopeDenied;
    // finder4 #1: the role and owner rules of POST /api/tenant/tasks.
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'tasks.create');
    if (denied) return denied;

    const rateCheck = await limiters.contacts.check(`tasks:${ctx.tenantId}`);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded', code: 'RATE_LIMIT_EXCEEDED' },
        { status: 429 }
      );
    }

    // H1: Zod plus field-level write permissions, as POST /api/tenant/tasks.
    const parsed = await parseV1Write(actor, 'tasks', await readJsonBody(request), v1CreateTaskSchema);
    if (parsed instanceof NextResponse) return parsed;
    const { data: body, stripped } = parsed;

    const [result] = await db.insert(tasks)
      .values({
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
        title: body.title,
        description: body.description || null,
        priority: body.priority || 'medium',
        dueDate: body.due_date ? new Date(body.due_date) : null,
        contactId: refOrNull(body.contact_id),
        dealId: refOrNull(body.deal_id),
        assignedTo: body.assigned_to || ctx.userId,
        completed: body.completed || false,
        completedAt: body.completed ? new Date() : null,
        status: body.completed ? 'completed' : 'pending',
      })
      .returning();

    if (!result) {
      throw new Error('Failed to create task');
    }

    // Map to snake_case for response
    const responseData = {
      id: result.id,
      title: result.title,
      description: result.description,
      priority: result.priority,
      status: result.status,
      completed: result.completed,
      due_date: result.dueDate,
      created_at: result.createdAt,
    };

    devLogger.request('POST', '/api/v1/tasks', 201, 0, undefined, ctx.userId);

    const [projected] = await enforceFieldRead(actor, 'tasks', [responseData]);
    return attachStrippedFields(NextResponse.json({ data: projected }, { status: 201 }), stripped);
  } catch (error) {
    devLogger.error(error as Error, 'POST /api/v1/tasks');
    return handleError(error);
  }
});
