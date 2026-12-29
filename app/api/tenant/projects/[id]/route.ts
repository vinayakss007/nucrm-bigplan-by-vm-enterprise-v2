/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiFail } from '@/lib/api/api-envelope';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateProjectSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { projects, milestones, projectTasks, tasks, users } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { firstForeignRef } from '@/lib/records/tenant-refs';
import { logError } from '@/lib/errors-server';
import { withApiRoute } from '@/lib/api/with-api-route';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { id } = await params;

    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid project ID' }, { status: 400 });
    }

    const [project] = await db.select()
      .from(projects)
      .where(and(
        eq(projects.id, id),
        eq(projects.tenantId, ctx.tenantId),
        isNull(projects.deletedAt),
      ));

    if (!project) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }

    // Fetch milestones
    const projectMilestones = await db.select()
      .from(milestones)
      .where(and(
        eq(milestones.projectId, id),
        eq(milestones.tenantId, ctx.tenantId),
      ));

    // Fetch linked tasks
    const linkedTasks = await db.select({
      id: tasks.id,
      title: tasks.title,
      status: tasks.status,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      assignedTo: tasks.assignedTo,
      assigneeName: users.fullName,
      addedAt: projectTasks.addedAt,
    })
    .from(projectTasks)
    .innerJoin(tasks, eq(tasks.id, projectTasks.taskId))
    .leftJoin(users, eq(users.id, tasks.assignedTo))
    .where(and(
      eq(projectTasks.projectId, id),
      eq(projectTasks.tenantId, ctx.tenantId),
    ));

    // #5061: the full-row project and milestone reads carry the tenant key.
    const { tenantId: _ptid, ...safeProject } = project as typeof project & { tenantId?: string };
    const safeMilestones = projectMilestones.map((m) => {
      const { tenantId: _mtid, ...safe } = m as typeof m & { tenantId?: string };
      return safe;
    });
    return NextResponse.json({
      data: { ...safeProject, milestones: safeMilestones, tasks: linkedTasks },
    });
 
 
  } catch (err) {
    await logError({ error: err, context: 'projects/[id] GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'projects', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'projects.edit');
    if (deny) return deny;

    const { id } = await params;

    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid project ID' }, { status: 400 });
    }

    const body = await readJsonBody(request);
    const validated = validateBody(updateProjectSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const badRef = await firstForeignRef(db, ctx.tenantId, { contact_id: v.contact_id, company_id: v.company_id, deal_id: v.deal_id });
    if (badRef) return NextResponse.json(apiFail('INVALID_REFERENCE', `${badRef} does not reference a record in this workspace`), { status: 400 });

    const expectedUpdatedAt = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, projects, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    const [updated] = await db.update(projects)
      .set({
        ...(v.name !== undefined && { name: v.name }),
        ...(v.description !== undefined && { description: v.description }),
        ...(v.status !== undefined && { status: v.status }),
        ...(v.start_date !== undefined && { startDate: v.start_date }),
        ...(v.end_date !== undefined && { endDate: v.end_date }),
        ...(v.owner_id !== undefined && { ownerId: v.owner_id }),
        ...(v.contact_id !== undefined && { contactId: v.contact_id || null }),
        ...(v.company_id !== undefined && { companyId: v.company_id || null }),
        ...(v.deal_id !== undefined && { dealId: v.deal_id || null }),
        updatedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(
        eq(projects.id, id),
        eq(projects.tenantId, ctx.tenantId),
        isNull(projects.deletedAt),
      ))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }

    const { tenantId: _tenantId, ...safeUpdated } = updated as typeof updated & { tenantId?: string };
    return NextResponse.json({ data: safeUpdated });
 
 
  } catch (err) {
    await logError({ error: err, context: 'projects/[id] PATCH', requestMethod: 'PATCH' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'projects', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'projects.delete');
    if (deny) return deny;

    const { id } = await params;

    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid project ID' }, { status: 400 });
    }

    const [deleted] = await db.update(projects)
      .set({
        deletedAt: new Date(),
        deletedBy: ctx.userId,
      })
      .where(and(
        eq(projects.id, id),
        eq(projects.tenantId, ctx.tenantId),
        isNull(projects.deletedAt),
      ))
      .returning();

    if (!deleted) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }

    return NextResponse.json({ data: { id: deleted.id, deleted: true } });
 
 
  } catch (err) {
    await logError({ error: err, context: 'projects/[id] DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});
