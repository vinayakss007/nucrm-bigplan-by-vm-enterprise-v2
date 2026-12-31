/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { requireTenantCtx, can } from '@/lib/tenant/context';
import { db } from '@/drizzle/db';
import { 
  deals as dealsTable, 
  contacts as contactsTable, 
  companies as companiesTable, 
  users as usersTable, 
  tasks as tasksTable, 
  dealStages,
  followUps as followUpsTable,
  leads as leadsTable
} from '@/drizzle/schema';
import { eq, and, sql, desc } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { isUuid } from '@/lib/id';
import DealDetailClient from '@/components/tenant/deal-detail-client';
import RecordVisit from '@/components/shared/record-visit';
import { BreadcrumbLabel } from '@/components/shared/breadcrumb';
import { withTenantScope } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { getActivityTimeline } from '@/lib/activity/timeline';
import AIAssistant from '@/components/tenant/ai/ai-assistant';
import RecordNextAction from '@/components/tenant/records/record-next-action';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function DealDetailPage({ params }: PageProps) {
  return withTenantScope(async () => {
  const ctx = await requireTenantCtx();
  const { id } = await params;
  if (!isUuid(id)) notFound(); // #5361: a non-UUID id (e.g. /import, /new) is a 404, not a failed DB cast

  // Get deal details using Drizzle
  const [dealResult] = await db.select({
    deal: dealsTable,
    first_name: contactsTable.firstName,
    last_name: contactsTable.lastName,
    contact_email: contactsTable.email,
    contact_id: contactsTable.id,
    company_name: companiesTable.name,
    company_id: companiesTable.id,
    company_website: companiesTable.website,
    assigned_name: usersTable.fullName,
    assigned_avatar: usersTable.avatarUrl,
    stage_name: dealStages.name
  })
  .from(dealsTable)
  .leftJoin(contactsTable, eq(contactsTable.id, dealsTable.contactId))
  .leftJoin(companiesTable, eq(companiesTable.id, dealsTable.companyId))
  .leftJoin(usersTable, eq(usersTable.id, dealsTable.assignedTo))
  .leftJoin(dealStages, eq(dealStages.id, dealsTable.stageId))
  .where(and(
    eq(dealsTable.id, id),
    eq(dealsTable.tenantId, ctx.tenantId),
    sql`${dealsTable.deletedAt} IS NULL`
  ))
  .limit(1);

  if (!dealResult) {
    notFound();
  }

  // Look up creator name separately (avoids raw SQL join issue)
  let createdByName: string | null = null;
  if (dealResult.deal.createdBy) {
    try {
      const [creator] = await db.select({ fullName: usersTable.fullName })
        .from(usersTable)
        .where(eq(usersTable.id, dealResult.deal.createdBy))
        .limit(1);
      createdByName = creator?.fullName ?? null;
    } catch (err) {
      // Non-critical: deal renders without creator name, but the failure is logged (#4495).
      void logError({ error: err, context: 'tenant/deals/[id] creator lookup', level: 'warning' });
    }
  }

  const deal = {
    ...dealResult.deal,
    first_name: dealResult.first_name,
    last_name: dealResult.last_name,
    contact_email: dealResult.contact_email,
    contact_id: dealResult.contact_id,
    company_name: dealResult.company_name,
    company_id: dealResult.company_id,
    company_website: dealResult.company_website,
    assigned_name: dealResult.assigned_name,
    assigned_avatar: dealResult.assigned_avatar,
    created_by_name: createdByName,
    stage: dealResult.stage_name, // Map stage_name to stage for legacy compatibility
    value: dealResult.deal.amount, // Map amount to value
  };

  // #1816: if this deal was created by converting a lead, resolve that lead so
  // the UI can show a "Converted from Lead →" back-link. The originating lead
  // id is stored in deals.metadata.source_lead_id by lib/leads/convert.
  const sourceLeadId = (dealResult.deal.metadata as { source_lead_id?: string } | null)?.source_lead_id;
  let sourceLead: { id: string; name: string } | null = null;
  if (sourceLeadId) {
    const [ld] = await db.select({
      id: leadsTable.id,
      full_name: leadsTable.fullName,
      first_name: leadsTable.firstName,
      last_name: leadsTable.lastName,
    })
    .from(leadsTable)
    .where(and(eq(leadsTable.id, sourceLeadId), eq(leadsTable.tenantId, ctx.tenantId)))
    .limit(1)
    .catch(() => []);
    if (ld) {
      const name = ld.full_name || `${ld.first_name ?? ''} ${ld.last_name ?? ''}`.trim() || 'Lead';
      sourceLead = { id: ld.id, name };
    }
  }

  // Get related tasks
  const tasks = await db.select({
    id: tasksTable.id,
    title: tasksTable.title,
    description: tasksTable.description,
    priority: tasksTable.priority,
    status: tasksTable.status,
    due_date: tasksTable.dueDate,
    completed: tasksTable.completed,
    created_at: tasksTable.createdAt
  })
  .from(tasksTable)
  .where(and(
    eq(tasksTable.dealId, id),
    eq(tasksTable.tenantId, ctx.tenantId),
    sql`${tasksTable.deletedAt} IS NULL`
  ))
  .orderBy(desc(tasksTable.createdAt));

  // #1815: the deal's follow-ups (followUps.dealId FK already existed but was
  // never surfaced on the deal). #3408: a refused read is NOT "no follow-ups" —
  // keep the page up, but tell the client the read failed so the panel cannot
  // print a false "No follow-ups scheduled".
  let followUpsLoadFailed = false;
  const followUpsList = await db.select({
    id: followUpsTable.id,
    title: followUpsTable.title,
    description: followUpsTable.description,
    due_date: followUpsTable.dueDate,
    status: followUpsTable.status,
    completed_at: followUpsTable.completedAt,
    assignee_name: usersTable.fullName,
  })
  .from(followUpsTable)
  .leftJoin(usersTable, eq(usersTable.id, followUpsTable.assignedTo))
  .where(and(
    eq(followUpsTable.dealId, id),
    eq(followUpsTable.tenantId, ctx.tenantId),
  ))
  .orderBy(desc(followUpsTable.dueDate))
  .limit(50)
  .catch(() => {
    followUpsLoadFailed = true;
    return [];
  });

  // #1820: unified activity timeline — merges activities + calls + notes for
  // this deal into one chronological feed.
  const activities = await getActivityTimeline('deal', id, ctx.tenantId, 100);

  const permissions = {
    canEdit: can(ctx, 'deals.edit'),
    canDelete: can(ctx, 'deals.delete'),
    canViewValue: can(ctx, 'deals.view_value'),
  };

  return (
    <>
    <AIAssistant
      entityType="deal"
      entityId={id}
      canEdit={permissions.canEdit}
      deal={{
        title: deal.title,
        stage: deal.stage,
        value: deal.value ? Number(deal.value) : undefined,
        first_name: deal.first_name,
        last_name: deal.last_name,
        close_date: deal.closeDate ? new Date(deal.closeDate).toISOString().slice(0, 10) : undefined,
      }}
    />
    <RecordVisit type="deal" id={id} label={deal.title} />
    <BreadcrumbLabel label={deal.title} />
    <RecordNextAction entityType="deal" entityId={id} contactId={dealResult.contact_id} contactEmail={dealResult.contact_email} />
    <DealDetailClient key={id}
      deal={deal}
      tasks={tasks}
      activities={activities}
      followUps={followUpsList}
      followUpsLoadFailed={followUpsLoadFailed}
      sourceLead={sourceLead}
      permissions={permissions}
      tenantId={ctx.tenantId}
      userId={ctx.userId}
    />
    </>
  );

  });
}
