/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { requireTenantCtx, can } from '@/lib/tenant/context';
import { db } from '@/drizzle/db';
import { projects, users, tenantMembers } from '@/drizzle/schema';
import { eq, and, sql, desc, isNull } from 'drizzle-orm';
import ProjectsDataTable from '@/components/tenant/projects-data-table';
import { withTenantScope } from '@/lib/api/with-api-route';
import { runParallelReads } from '@/lib/db/request-connection';

export default async function ProjectsPage() {
  return withTenantScope(async () => {
  const ctx = await requireTenantCtx();
  const permissions = {
    canCreate: can(ctx, 'projects.create'),
    canEdit: can(ctx, 'projects.edit'),
    canDelete: can(ctx, 'projects.delete'),
  };

  const [projectsData, teamMembers] = await runParallelReads([
    () => db.select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      status: projects.status,
      startDate: projects.startDate,
      endDate: projects.endDate,
      ownerId: projects.ownerId,
      createdAt: projects.createdAt,
      ownerName: users.fullName,
      taskCount: sql<number>`0`,
      completedCount: sql<number>`0`,
    })
    .from(projects)
    .leftJoin(users, eq(users.id, projects.ownerId))
    .where(and(
      eq(projects.tenantId, ctx.tenantId),
      isNull(projects.deletedAt),
    ))
    .orderBy(desc(projects.createdAt))
    .limit(20),

    () => db
      .select({
        user_id: tenantMembers.userId,
        full_name: users.fullName,
      })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(and(
        eq(tenantMembers.tenantId, ctx.tenantId),
        eq(tenantMembers.status, 'active'),
      )),
  ]);

  const projectsList = projectsData.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    status: p.status,
    start_date: p.startDate,
    end_date: p.endDate,
    owner_id: p.ownerId,
    owner_name: p.ownerName,
    task_count: p.taskCount ?? 0,
    completed_count: p.completedCount ?? 0,
    created_at: p.createdAt.toISOString(),
  }));

  return (
    <ProjectsDataTable
      initialProjects={projectsList}
      teamMembers={teamMembers.map((m) => ({
        user_id: m.user_id,
        full_name: m.full_name ?? '',
      }))}
      permissions={permissions}
    />
  );

  });
}
