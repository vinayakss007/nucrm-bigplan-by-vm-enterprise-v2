/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createProjectSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { db } from '@/drizzle/db';
import { projects, users } from '@/drizzle/schema';
import { eq, and, sql, desc, isNull, ilike, or } from 'drizzle-orm';
import { escapeLike } from '@/lib/api/sanitize-like';
import { ModuleRegistry } from '@/lib/modules/registry';
import { withApiRoute } from '@/lib/api/with-api-route';
import { firstForeignRef, dealParties } from '@/lib/records/tenant-refs';
import { parseLimitOffset } from '@/lib/api/query-params';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { searchParams } = new URL(request.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 100, maxLimit: 500 });
    const q = searchParams.get('q')?.trim();

    const filters = [
      eq(projects.tenantId, ctx.tenantId),
      isNull(projects.deletedAt),
    ];
    // #3752: server-side search so the projects table's q filters the whole
    // tenant, not just the current page (DataTable only filters loaded rows).
    if (q) filters.push(or(ilike(projects.name, `%${escapeLike(q)}%`), ilike(projects.description, `%${escapeLike(q)}%`))!);
    // 0162: list a deal's / contact's / company's projects (runtime audit G3).
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    for (const [param, column] of [['dealId', projects.dealId], ['contactId', projects.contactId], ['companyId', projects.companyId]] as const) {
      const value = searchParams.get(param);
      if (!value) continue;
      if (!UUID.test(value)) return NextResponse.json(apiFail('INVALID_FILTER', `Invalid ${param}`), { status: 400 });
      filters.push(eq(column, value));
    }

    const [countRes] = await db.select({
      count: sql<number>`count(*)::int`,
    })
    .from(projects)
    .where(and(...filters));

    const data = await db.select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      status: projects.status,
      startDate: projects.startDate,
      endDate: projects.endDate,
      ownerId: projects.ownerId,
      contactId: projects.contactId,
      companyId: projects.companyId,
      dealId: projects.dealId,
      createdAt: projects.createdAt,
      ownerName: users.fullName,
      taskCount: sql<number>`(
        SELECT count(*)::int FROM project_tasks pt
        WHERE pt.project_id = ${projects.id}
      )`,
      completedCount: sql<number>`(
        SELECT count(*)::int FROM project_tasks pt
        INNER JOIN tasks t ON t.id = pt.task_id
        WHERE pt.project_id = ${projects.id} AND t.status = 'completed'
      )`,
    })
    .from(projects)
    .leftJoin(users, eq(users.id, projects.ownerId))
    .where(and(...filters))
    .orderBy(desc(projects.createdAt))
    .limit(limit)
    .offset(offset);

    return NextResponse.json({ data, total: countRes?.count ?? 0 });
 
 
  } catch (err) {
    void logError({ error: err, context: 'tenant/projects GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'projects', 'post');
    if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'projects.create');
    if (deny) return deny;

    // Plan gate check
    const gate = await ModuleRegistry.checkPlanGate(ctx.tenantId, 'project-management');
    if (!gate.ok) {
      return NextResponse.json({ error: gate.error }, { status: 403 });
    }

    const body = await readJsonBody(request);
    const validated = validateBody(createProjectSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const badRef = await firstForeignRef(db, ctx.tenantId, { contact_id: v.contact_id, company_id: v.company_id, deal_id: v.deal_id });
    if (badRef) return NextResponse.json(apiFail('INVALID_REFERENCE', `${badRef} does not reference a record in this workspace`), { status: 400 });
    // Started from a deal: the project is for the deal's customer unless told otherwise.
    const fromDeal = v.deal_id ? await dealParties(db, ctx.tenantId, v.deal_id) : null;

    const [newProject] = await db.insert(projects)
      .values({
        tenantId: ctx.tenantId,
        name: v.name,
        description: v.description ?? null,
        status: v.status,
        startDate: v.start_date ?? null,
        endDate: v.end_date ?? null,
        ownerId: v.owner_id || ctx.userId,
        contactId: v.contact_id || fromDeal?.contactId || null,
        companyId: v.company_id || fromDeal?.companyId || null,
        dealId: v.deal_id || null,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      })
      .returning();

    // #5061: never hand the tenant key back to the client.
    const { tenantId: _tenantId, ...safeProject } = (newProject ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeProject }, { status: 201 });
 
 
  } catch (err) {
    void logError({ error: err, context: 'tenant/projects POST' });
    return apiError(err);
  }
});
