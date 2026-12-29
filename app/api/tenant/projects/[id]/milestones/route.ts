/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createMilestoneSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { milestones, projects } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { logError } from '@/lib/errors-server';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { id } = await params;

    if (!UUID_RE.test(id)) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid project ID'), { status: 400 });
    }

    // Verify project belongs to tenant
    const [project] = await db.select({ id: projects.id })
      .from(projects)
      .where(and(
        eq(projects.id, id),
        eq(projects.tenantId, ctx.tenantId),
        isNull(projects.deletedAt),
      ));

    if (!project) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Project not found'), { status: 404 });
    }

    const fullRows = await db.select()
      .from(milestones)
      .where(and(
        eq(milestones.projectId, id),
        eq(milestones.tenantId, ctx.tenantId),
      ));

    // #5061: full-row read; the tenant key never leaves the API.
    return NextResponse.json({ data: stripTenantIdMany(fullRows) });
 
 
  } catch (err) {
    await logError({ error: err, context: 'milestones GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'projects.edit');
    if (deny) return deny;

    const { id } = await params;

    if (!UUID_RE.test(id)) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid project ID'), { status: 400 });
    }

    // Verify project belongs to tenant
    const [project] = await db.select({ id: projects.id })
      .from(projects)
      .where(and(
        eq(projects.id, id),
        eq(projects.tenantId, ctx.tenantId),
        isNull(projects.deletedAt),
      ));

    if (!project) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Project not found'), { status: 404 });
    }

    const body = await readJsonBody(request);
    const validated = validateBody(createMilestoneSchema, { ...body, project_id: id });
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const [newMilestone] = await db.insert(milestones)
      .values({
        tenantId: ctx.tenantId,
        projectId: id,
        title: v.title,
        dueDate: v.due_date ?? null,
      })
      .returning();

    return NextResponse.json({ data: stripTenantId(newMilestone) }, { status: 201 });
 
 
  } catch (err) {
    await logError({ error: err, context: 'milestones POST', requestMethod: 'POST' });
    return apiError(err);
  }
});

const updateMilestoneSchema = z.object({
  milestone_id: uuidIdSchema,
  title: z.string().trim().max(200).optional(),
  due_date: z.string().date().optional().nullable(),
  completed: z.boolean().optional(),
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
      return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid project ID'), { status: 400 });
    }

    const body = await readJsonBody(request);
    const validated = validateBody(updateMilestoneSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, milestones, v.milestone_id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    const [updated] = await db.update(milestones)
      .set({
        ...(v.title !== undefined && { title: v.title }),
        ...(v.due_date !== undefined && { dueDate: v.due_date }),
        ...(v.completed !== undefined && {
          completed: v.completed,
          completedAt: v.completed ? new Date() : null,
        }),
      })
      .where(and(
        eq(milestones.id, v.milestone_id),
        eq(milestones.projectId, id),
        eq(milestones.tenantId, ctx.tenantId),
      ))
      .returning();

    if (!updated) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Milestone not found'), { status: 404 });
    }

    return NextResponse.json({ data: stripTenantId(updated) });
 
 
  } catch (err) {
    await logError({ error: err, context: 'milestones PATCH', requestMethod: 'PATCH' });
    return apiError(err);
  }
});

const deleteMilestoneSchema = z.object({
  milestone_id: uuidIdSchema,
});

export const DELETE = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'projects', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'projects.edit');
    if (deny) return deny;

    const { id } = await params;

    if (!UUID_RE.test(id)) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid project ID'), { status: 400 });
    }

    const body = await readJsonBody(request);
    const validated = validateBody(deleteMilestoneSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const [deleted] = await db.delete(milestones)
      .where(and(
        eq(milestones.id, v.milestone_id),
        eq(milestones.projectId, id),
        eq(milestones.tenantId, ctx.tenantId),
      ))
      .returning();

    if (!deleted) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Milestone not found'), { status: 404 });
    }

    return NextResponse.json({ data: { id: deleted.id, deleted: true } });
 
 
  } catch (err) {
    await logError({ error: err, context: 'milestones DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});
