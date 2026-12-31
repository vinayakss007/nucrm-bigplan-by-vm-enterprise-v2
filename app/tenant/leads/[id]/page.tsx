/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { requireTenantCtx } from '@/lib/tenant/context';
import { db } from '@/drizzle/db';
import { leads, users, contacts, tenantMembers, products, services, teams, followUps } from '@/drizzle/schema';
import { eq, and, sql, desc, or, ilike } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { isUuid } from '@/lib/id';
import LeadDetailClient from '@/components/tenant/lead-detail-client';
import RecordVisit from '@/components/shared/record-visit';
import { BreadcrumbLabel } from '@/components/shared/breadcrumb';
import RecordNextAction from '@/components/tenant/records/record-next-action';
import type { Lead, Activity, RelatedContact } from '@/components/tenant/lead-detail-client';
import { withTenantScope } from '@/lib/api/with-api-route';
import { runParallelReads } from '@/lib/db/request-connection';
import { getActivityTimeline } from '@/lib/activity/timeline';

interface PageProps {
  params: Promise<{ id: string }>;
}

const stripNulls = (obj: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, v ?? undefined]));

export default async function LeadDetailPage({ params }: PageProps) {
  return withTenantScope(async () => {
  const ctx = await requireTenantCtx();
  const { id } = await params;
  if (!isUuid(id)) notFound(); // #5361: a non-UUID id (e.g. /import, /new) is a 404, not a failed DB cast
  
  // Get lead details
  const [lead] = await db.select({
    id: leads.id,
    tenant_id: leads.tenantId,
    first_name: leads.firstName,
    last_name: leads.lastName,
    full_name: leads.fullName,
    email: leads.email,
    phone: leads.phone,
    company_name: leads.companyName,
    title: leads.title,
    lead_source: leads.source,
    lead_status: leads.leadStatus,
    lifecycle_stage: leads.lifecycleStage,
    score: leads.score,
    budget: leads.budget,
    authority_level: leads.authorityLevel,
    timeline: leads.timeline,
    linkedin_url: leads.linkedinUrl,
    notes: leads.notes,
    internal_notes: leads.internalNotes,
    assigned_to: leads.assignedTo,
    contact_id: leads.contactId,
    created_by: leads.createdBy,
    created_at: leads.createdAt,
    updated_at: leads.updatedAt,
    // What the lead is a request for, and its owning team (WF-02/WF-04)
    requested_product_id: leads.requestedProductId,
    requested_service_id: leads.requestedServiceId,
    team_id: leads.teamId,
    requested_product_name: products.name,
    requested_service_name: services.name,
    team_name: teams.name,
    // Joined fields
    assigned_name: users.fullName,
    assigned_avatar: users.avatarUrl,
    assigned_email: users.email,
  })
  .from(leads)
  .leftJoin(users, eq(users.id, leads.assignedTo))
  .leftJoin(products, eq(products.id, leads.requestedProductId))
  .leftJoin(services, eq(services.id, leads.requestedServiceId))
  .leftJoin(teams, eq(teams.id, leads.teamId))
  .where(and(
    eq(leads.id, id),
    eq(leads.tenantId, ctx.tenantId),
    sql`${leads.deletedAt} IS NULL`
  ))
  .limit(1);
  
  if (!lead) {
    notFound();
  }

  // All five are independent once `lead` is resolved — fire together
  // (was 5 serial WAN round-trips).
  let followUpsFailed = false;
  const [[creator], activities, relatedContacts, teamMembers, followUpsList] = await runParallelReads([
  // Get created_by_name (separate join for multiple user references)
  () => db.select({ fullName: users.fullName })
    .from(users)
    .where(eq(users.id, lead.created_by as string))
    .limit(1),

  // #1820: unified activity timeline — merges lead_activities + activities +
  // notes for this lead into one chronological feed (previously the lead page
  // only read lead_activities, so cross-module history was invisible here).
  () => getActivityTimeline('lead', id, ctx.tenantId, 100),

  // Get related contacts
  () => db.select({
    id: contacts.id,
    first_name: contacts.firstName,
    last_name: contacts.lastName,
    email: contacts.email,
    phone: contacts.phone,
    company_id: contacts.companyId,
  })
  .from(contacts)
  .where(and(
    eq(contacts.tenantId, ctx.tenantId),
    sql`${contacts.deletedAt} IS NULL`,
    or(
      lead.email ? ilike(contacts.email, lead.email as string) : sql`false`,
      lead.phone ? eq(contacts.phone, lead.phone as string) : sql`false`
    )
  ))
  .limit(5),

  // Get team members for assignment
  () => db.select({
    user_id: tenantMembers.userId,
    // COALESCE so full_name is a non-null string, matching the client's
    // TeamMemberOpt type (avoids the previous `as any` cast).
    full_name: sql<string>`COALESCE(${users.fullName}, '')`,
    avatar_url: users.avatarUrl,
    email: users.email,
  })
  .from(tenantMembers)
  .innerJoin(users, eq(users.id, tenantMembers.userId))
  .where(and(
    eq(tenantMembers.tenantId, ctx.tenantId),
    eq(tenantMembers.status, 'active')
  ))
  .orderBy(users.fullName),

  // #1815: the lead's follow-ups (FK already existed but was never surfaced on
  // the record). Wrapped in a fallback so a failure never breaks the page.
  () => db.select({
    id: followUps.id,
    title: followUps.title,
    description: followUps.description,
    due_date: followUps.dueDate,
    status: followUps.status,
    completed_at: followUps.completedAt,
    assignee_name: users.fullName,
  })
  .from(followUps)
  .leftJoin(users, eq(users.id, followUps.assignedTo))
  .where(and(
    eq(followUps.leadId, id),
    eq(followUps.tenantId, ctx.tenantId),
  ))
  .orderBy(desc(followUps.dueDate))
  .limit(50)
  .catch(() => { followUpsFailed = true; return []; }),
  ]);

  // Attach created_by_name without mutating (and casting) the query row:
  // build a new typed object with the extra field.
  const leadWithCreator = { ...lead, created_by_name: creator?.fullName ?? null };

  return (
    <>
    <RecordVisit type="lead" id={id} label={`${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim() || lead.company_name} />
    <BreadcrumbLabel label={`${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim() || lead.company_name} />
    <RecordNextAction entityType="lead" entityId={id} contactId={lead.contact_id ?? null} contactEmail={lead.email ?? null} />
    <LeadDetailClient key={id}
      lead={stripNulls(leadWithCreator) as unknown as Lead}
      activities={activities as unknown as Activity[]}
      relatedContacts={relatedContacts.map(c => stripNulls(c) as unknown as RelatedContact)}
      teamMembers={teamMembers}
      followUps={followUpsList}
      followUpsLoadFailed={followUpsFailed}
      tenantId={ctx.tenantId}
      userId={ctx.userId}
    />
    </>
  );

  });
}
