/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { requireTenantCtx, can } from '@/lib/tenant/context';
import { db } from '@/drizzle/db';
import { deals, contacts, companies, users, tenantMembers, pipelines, dealStages } from '@/drizzle/schema';
import { eq, and, or, isNull, desc, asc } from 'drizzle-orm';
import { DROPDOWN_LIMIT } from '@/lib/api/query-params';
import { getUserDefaultView } from '@/lib/user-defaults';
import dynamic from 'next/dynamic';
import { withTenantScope } from '@/lib/api/with-api-route';
import { runParallelReads } from '@/lib/db/request-connection';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import type {
  DealRow,
  DealStageOption,
  DealContactOption,
  DealCompanyOption,
  DealTeamMemberOption,
  DealPipelineOption,
} from './types';
import { selectPipeline } from './pipeline-selection';

// #1117 — use the shared ListSkeleton so the deals loading state matches
// the rest of the app instead of a bespoke spinner.
const DealsPageClient = dynamic(() => import('./deals-page-client'), {
  loading: () => <ListSkeleton />,
});

export default async function DealsPage({ searchParams }: { searchParams: Promise<{ pipeline?: string }> }) {
  return withTenantScope(async () => {
  const ctx = await requireTenantCtx();
  const tid = ctx.tenantId;

  // #4771: the page used to pin every read to the DEFAULT pipeline, so deals
  // in any other pipeline were invisible. The requested pipeline wins, then
  // the default, then the first.
  const pipelinesList: DealPipelineOption[] = await db
    .select({ id: pipelines.id, name: pipelines.name, isDefault: pipelines.isDefault })
    .from(pipelines)
    .where(eq(pipelines.tenantId, tid))
    .orderBy(desc(pipelines.isDefault), asc(pipelines.name));

  const sp = await searchParams;
  const selectedPipeline = selectPipeline(pipelinesList, sp.pipeline);
  const selectedPipelineId = selectedPipeline?.id ?? null;

  const permissions = {
    canCreate:   can(ctx, 'deals.create'),
    canEdit:     can(ctx, 'deals.edit'),
    canDelete:   can(ctx, 'deals.delete'),
    canViewAll:  can(ctx, 'deals.view_all'),
    canViewValue: can(ctx, 'deals.view_value'),
  };
  const viewAll = permissions.canViewAll;

  const filters = [eq(deals.tenantId, tid), isNull(deals.deletedAt)];
  if (!viewAll) {
    filters.push(or(eq(deals.assignedTo, ctx.userId), eq(deals.createdBy, ctx.userId))!);
  }
  if (selectedPipelineId) filters.push(eq(deals.pipelineId, selectedPipelineId));

  const [dealsList, stagesList, contactsList, companiesList, teamMembers] = await runParallelReads([
    () => db
      .select({
        id: deals.id,
        tenantId: deals.tenantId,
        title: deals.title,
        amount: deals.amount,
        stageId: deals.stageId,
        close_date: deals.closeDate,
        contact_id: deals.contactId,
        company_id: deals.companyId,
        assigned_to: deals.assignedTo,
        created_at: deals.createdAt,
        updated_at: deals.updatedAt,
        first_name: contacts.firstName,
        last_name: contacts.lastName,
        company_name: companies.name,
        stage_name: dealStages.name,
        stage_order: dealStages.order,
      })
      .from(deals)
      .leftJoin(contacts, eq(contacts.id, deals.contactId))
      .leftJoin(companies, eq(companies.id, deals.companyId))
      .leftJoin(dealStages, eq(dealStages.id, deals.stageId))
      .where(and(...filters))
      .orderBy(desc(deals.createdAt))
      .limit(200),

    () => db
      .select({
        id: dealStages.id,
        name: dealStages.name,
        order: dealStages.order,
        pipelineId: dealStages.pipelineId,
      })
      .from(dealStages)
      .innerJoin(pipelines, eq(pipelines.id, dealStages.pipelineId))
      .where(and(
        eq(pipelines.tenantId, tid),
        selectedPipelineId ? eq(pipelines.id, selectedPipelineId) : eq(pipelines.isDefault, true),
      ))
      .orderBy(asc(dealStages.order)),

    () => db.query.contacts.findMany({
      where: eq(contacts.tenantId, tid),
      columns: { id: true, firstName: true, lastName: true },
      orderBy: [asc(contacts.firstName)],
      limit: DROPDOWN_LIMIT
    }),

    () => db.query.companies.findMany({
      where: eq(companies.tenantId, tid),
      columns: { id: true, name: true },
      orderBy: [asc(companies.name)],
      limit: DROPDOWN_LIMIT
    }),

    () => db
      .select({
        user_id: tenantMembers.userId,
        full_name: users.fullName,
      })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(and(eq(tenantMembers.tenantId, tid), eq(tenantMembers.status, 'active')))
      .limit(DROPDOWN_LIMIT)
  ]);

  const defaultView = await getUserDefaultView(tid, ctx.userId);

  // Normalize Drizzle rows (Date objects, decimal strings) into the plain,
  // JSON-serializable shapes the client tree expects. This keeps the
  // server → client boundary fully typed instead of casting to `any` (#1341).
  const initialDeals: DealRow[] = dealsList.map((d) => ({
    id: d.id,
    title: d.title,
    amount: d.amount != null ? Number(d.amount) : 0,
    stageId: d.stageId,
    stage_name: d.stage_name,
    close_date: d.close_date ? d.close_date.toISOString() : null,
    contact_id: d.contact_id,
    company_id: d.company_id,
    first_name: d.first_name,
    last_name: d.last_name,
    company_name: d.company_name,
    assigned_to: d.assigned_to,
    created_at: d.created_at ? d.created_at.toISOString() : new Date(0).toISOString(),
  }));

  const stages: DealStageOption[] = stagesList.map((s) => ({
    id: s.id,
    name: s.name,
    order: s.order ?? 0,
    pipelineId: s.pipelineId,
  }));

  const contactOptions: DealContactOption[] = contactsList.map((c) => ({
    id: c.id,
    first_name: c.firstName,
    last_name: c.lastName ?? '',
  }));

  const companyOptions: DealCompanyOption[] = companiesList.map((c) => ({
    id: c.id,
    name: c.name,
  }));

  const teamMemberOptions: DealTeamMemberOption[] = teamMembers.map((m) => ({
    user_id: m.user_id,
    full_name: m.full_name ?? '',
  }));

  return (
    <DealsPageClient
      initialDeals={initialDeals}
      stages={stages}
      contacts={contactOptions}
      companies={companyOptions}
      teamMembers={teamMemberOptions}
      permissions={permissions}
      defaultView={defaultView}
      pipelines={pipelinesList}
      selectedPipelineId={selectedPipelineId}
    />
  );

  });
}
