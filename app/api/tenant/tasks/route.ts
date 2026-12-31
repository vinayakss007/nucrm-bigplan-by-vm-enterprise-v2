/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createTaskSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm, can } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { tasks, contacts, deals, users, tenants, plans, activities } from '@/drizzle/schema';
import { eq, and, or, sql, desc, asc, gte, lte, isNull, ilike, inArray } from 'drizzle-orm';
import { isUuid } from '@/lib/id';
import { apiFail } from '@/lib/api/api-envelope';
import { escapeLike } from '@/lib/api/sanitize-like';
import { checkRateLimit } from '@/lib/rate-limit';
import { fireWebhooks } from '@/lib/webhooks';
import { logError } from '@/lib/errors-server';
import { createNotification } from '@/lib/notifications';
import { cache } from '@/lib/cache';
import { withApiRoute } from '@/lib/api/with-api-route';
import { enforceFieldRead, enforceFieldWrite, attachStrippedFields } from '@/lib/rbac/enforce';
import { getRecordGrantCondition } from '@/lib/rbac/record-scope';
import { stageTaskCreateResponse } from '@/lib/rbac/approval-producer';
import { parseLimitOffset } from '@/lib/api/query-params';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { searchParams } = new URL(request.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 100, maxLimit: 500 });
    const dueStart = searchParams.get('due_start');
    const dueEnd = searchParams.get('due_end');
    const contactId = searchParams.get('contact_id');
    const dealId = searchParams.get('deal_id');
    const q = searchParams.get('q')?.trim();
    const companyId = searchParams.get('company_id');
    if (companyId && !isUuid(companyId)) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid company_id'), { status: 400 });

    const filters = [
      eq(tasks.tenantId, ctx.tenantId),
      isNull(tasks.deletedAt)
    ];
    // Record-scoped reads for the shared Next Action block (#4710).
    if (contactId) filters.push(eq(tasks.contactId, contactId));
    if (dealId) filters.push(eq(tasks.dealId, dealId));
    // UX audit (company related records): a company's tasks are the ones on
    // the company itself or on one of its contacts or deals, same tenant only.
    if (companyId) {
      filters.push(or(
        eq(tasks.companyId, companyId),
        inArray(tasks.contactId, db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, ctx.tenantId), eq(contacts.companyId, companyId), isNull(contacts.deletedAt)))),
        inArray(tasks.dealId, db.select({ id: deals.id }).from(deals).where(and(eq(deals.tenantId, ctx.tenantId), eq(deals.companyId, companyId), isNull(deals.deletedAt)))),
      )!);
    }
    // #3752: the table's search box sends q; filter in SQL so search covers
    // the whole tenant, not only the rows already loaded on this page.
    if (q) filters.push(or(ilike(tasks.title, `%${escapeLike(q)}%`), ilike(tasks.description, `%${escapeLike(q)}%`))!);

    if (!can(ctx, 'tasks.view_all')) {
      const ownerScope = or(eq(tasks.assignedTo, ctx.userId), eq(tasks.createdBy, ctx.userId))!;
      const grantScope = await getRecordGrantCondition(ctx, 'tasks', tasks.id);
      filters.push(grantScope ? or(ownerScope, grantScope)! : ownerScope);
    }

    if (dueStart) filters.push(gte(tasks.dueDate, new Date(dueStart)));
    if (dueEnd)   filters.push(lte(tasks.dueDate, new Date(dueEnd)));

    const [countRes] = await db.select({ 
      count: sql<number>`count(*)::int` 
    })
    .from(tasks)
    .where(and(...filters));

    const data = await db.select({
      id: tasks.id,
      title: tasks.title,
      description: tasks.description,
      priority: tasks.priority,
      status: tasks.status,
      completed: tasks.completed,
      dueDate: tasks.dueDate,
      completedAt: tasks.completedAt,
      contactId: tasks.contactId,
      dealId: tasks.dealId,
      assignedTo: tasks.assignedTo,
      createdAt: tasks.createdAt,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      dealTitle: deals.title,
      assigneeName: users.fullName
    })
    .from(tasks)
    .leftJoin(contacts, eq(contacts.id, tasks.contactId))
    .leftJoin(deals, eq(deals.id, tasks.dealId))
    .leftJoin(users, eq(users.id, tasks.assignedTo))
    .where(and(...filters))
    .orderBy(asc(tasks.dueDate), desc(tasks.createdAt))
    .limit(limit)
    .offset(offset);

    // Map camelCase to snake_case for frontend compatibility
    const response = {
      // #2597 A2: project the list through the role's read restrictions.
      data: await enforceFieldRead(ctx, 'tasks', data.map(t => ({
        id: t.id,
        title: t.title,
        description: t.description,
        priority: t.priority,
        status: t.status,
        completed: t.completed,
        due_date: t.dueDate,
        completed_at: t.completedAt,
        contact_id: t.contactId,
        deal_id: t.dealId,
        assigned_to: t.assignedTo,
        created_at: t.createdAt,
        first_name: t.firstName,
        last_name: t.lastName,
        deal_title: t.dealTitle,
        assignee_name: t.assigneeName,
      }))),
      total: countRes?.count ?? 0,
    };
    // Role-qualify the cache key: the response is now field-projected, so it
    // must never be served to a role with different restrictions (#2597).
    const cacheKey = `tenant:${ctx.tenantId}:tasks:${ctx.roleSlug}:${searchParams.toString()}`;
    cache.set(cacheKey, response, 30);
    return NextResponse.json(response);
  

  } catch (err) {
    void logError({ error: err, context: 'tenant/tasks GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tasks.create');
    if (deny) return deny;

    const limited = await checkRateLimit(request, { action: 'tasks_create', max: 100, windowMinutes: 60 });
    if (limited) return limited;

    const rawBody = await readJsonBody(request);
    // #2597 A2: drop keys the role may not write (STRIP, not 403) before the column map.
    const { body, stripped } = await enforceFieldWrite(ctx, 'tasks', rawBody);
    const validated = validateBody(createTaskSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Enforce plan task limit
    const [tenantWithPlan] = await db.select({
      features: plans.features
    })
    .from(tenants)
    .innerJoin(plans, eq(plans.id, tenants.planId))
    .where(eq(tenants.id, ctx.tenantId));

    const features = tenantWithPlan?.features as Record<string, unknown> | null;
    const maxTasks = (features?.max_tasks ?? 0) as number;
    
    if (maxTasks > 0) {
      const [taskCount] = await db.select({ 
        count: sql<number>`count(*)::int` 
      })
      .from(tasks)
      .where(and(eq(tasks.tenantId, ctx.tenantId), isNull(tasks.deletedAt)));

      if ((taskCount?.count ?? 0) >= maxTasks) {
        return NextResponse.json({
          error: `Task limit reached (${maxTasks}). Upgrade your plan to create more tasks.`,
        }, { status: 403 });
      }
    }

    // #2597 POST staging: a rule-matched create is held for approval. The task
    // limit check above has already run; only the row write is deferred.
    const staged = await stageTaskCreateResponse(ctx, v, v);
    if (staged) return staged;

    let newTask: typeof tasks.$inferSelect | undefined;

    await db.transaction(async (tx) => {
      [newTask] = await tx.insert(tasks)
        .values({
          tenantId: ctx.tenantId,
          createdBy: ctx.userId,
          title: v.title,
          description: v.description,
          dueDate: v.due_date ? new Date(v.due_date) : null,
          priority: v.priority,
          contactId: v.contact_id || null,
          dealId: v.deal_id || null,
          assignedTo: v.assigned_to || ctx.userId,
          status: v.status,
          completed: v.status === 'completed',
          completedAt: v.status === 'completed' ? new Date() : null,
        })
        .returning();

      if (!newTask) throw new Error('Failed to create task');

      await tx.insert(activities)
        .values({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          contactId: v.contact_id || null,
          dealId: v.deal_id || null,
          entityType: 'task',
          entityId: newTask.id,
          eventType: 'task_created',
          action: 'create',
          description: `Created task: ${v.title}`,
        });
    });

    if (!newTask) {
      return NextResponse.json({ error: 'Failed to create task' }, { status: 500 });
    }

    if (v.assigned_to && v.assigned_to !== ctx.userId) {
      createNotification({
        userId: v.assigned_to,
        tenantId: ctx.tenantId,
        type: 'task_assigned',
        title: `Task assigned: ${v.title}`,
        body: v.description?.slice(0, 150) ?? '',
        entity_type: 'task',
        link: `/tenant/tasks/${newTask.id}`,
      }).catch((err) => logError({ error: err, context: 'tenant/tasks async side-effect' }));
    }

    fireWebhooks(ctx.tenantId, 'task.created', { id: newTask.id, title: v.title }).catch((err) => logError({ error: err, context: 'tenant/tasks fireWebhooks task.created' }));

    // #4753: task.created is offered in the automation builder; dispatch it.
    try {
      const { scheduleAutomations } = await import('@/lib/automation/schedule');
      scheduleAutomations({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        event: 'task.created',
        contactId: newTask.contactId ?? undefined,
        dealId: newTask.dealId ?? undefined,
        data: { ...newTask },
      }).catch((err) => { void logError({ error: err, context: 'tenant/tasks task.created automation' }); });
    } catch (e) {
      await logError({ error: e, context: 'tenant/tasks automation import' });
    }

    // #2597 A2: project the created task through the read restrictions.
    const [created] = await enforceFieldRead(ctx, 'tasks', [{ id: newTask.id, title: newTask.title, description: newTask.description, priority: newTask.priority, status: newTask.status, completed: newTask.completed, due_date: newTask.dueDate ? newTask.dueDate.toISOString() : null, completed_at: newTask.completedAt ? newTask.completedAt.toISOString() : null, contact_id: newTask.contactId, deal_id: newTask.dealId, assigned_to: newTask.assignedTo, created_at: (newTask.createdAt ?? new Date()).toISOString(), updated_at: newTask.updatedAt?.toISOString(), tenant_id: newTask.tenantId, user_id: newTask.createdBy }]);
    // #5061: full-row write; the tenant key never leaves the API.
    const { tenantId: _tenantId, ...safeCreated } = (created ?? {}) as Record<string, unknown>;
    return attachStrippedFields(NextResponse.json({ data: safeCreated }, { status: 201 }), stripped);
 
 
  } catch (err) {
    void logError({ error: err, context: 'tenant/tasks POST' });
    return apiError(err);
  }
});
