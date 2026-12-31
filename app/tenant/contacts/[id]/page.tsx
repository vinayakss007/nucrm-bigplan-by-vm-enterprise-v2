/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { requireTenantCtx, can } from '@/lib/tenant/context';
import { db } from '@/drizzle/db';
import { 
  contacts as contactsTable, 
  deals as dealsTable, 
  tasks as tasksTable, 
  companies as companiesTable, 
  users as usersTable, 
  tenantMembers as tenantMembersTable,
  dealStages,
  invoices,
  orders,
  contracts,
  serviceSubscriptions,
  quotes,
  callLogs,
  supportTickets,
  followUps,
  leads as leadsTable,
} from '@/drizzle/schema';
import { eq, and, sql, desc, isNull } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { isUuid } from '@/lib/id';
import ContactDetailClient from '@/components/tenant/contact-detail-client';
import RecordVisit from '@/components/shared/record-visit';
import { BreadcrumbLabel } from '@/components/shared/breadcrumb';
import RecordNextAction from '@/components/tenant/records/record-next-action';
import { withTenantScope } from '@/lib/api/with-api-route';
import { runParallelReads } from '@/lib/db/request-connection';
import { getActivityTimeline } from '@/lib/activity/timeline';
import AIAssistant from '@/components/tenant/ai/ai-assistant';

export default async function ContactDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return withTenantScope(async () => {
  const ctx = await requireTenantCtx();
  const { id: contactId } = await params;
  if (!isUuid(contactId)) notFound(); // #5361: a non-UUID id (e.g. /import, /new) is a 404, not a failed DB cast

  let followUpsFailed = false;
  let ticketsFailed = false;
  let billingFailed = false;
  // #4055: thunks on worker clients — a bare Promise.all here serialized on
  // the one pinned connection (10 round trips one-at-a-time).
  const [contactResult, activities, deals, tasks, companies, teamMembers, billingData, callLogsList, ticketsList, followUpsList] = await runParallelReads([
    () => db.select({
      contact: contactsTable,
      company_name: companiesTable.name,
      assigned_name: usersTable.fullName,
      created_by_name: sql<string>`u2.full_name`
    })
    .from(contactsTable)
    .leftJoin(companiesTable, eq(companiesTable.id, contactsTable.companyId))
    .leftJoin(usersTable, eq(usersTable.id, contactsTable.assignedTo))
    .leftJoin(sql`public.users u2`, eq(sql`u2.id`, contactsTable.createdBy))
    .where(and(
      eq(contactsTable.id, contactId),
      eq(contactsTable.tenantId, ctx.tenantId),
      sql`${contactsTable.deletedAt} IS NULL`
    ))
    .limit(1),

    // #1820: unified activity timeline — merges activities + calls + notes for
    // this contact into one chronological feed (previously the Activity tab
    // read only the `activities` table; calls were shown in a separate tab).
    () => getActivityTimeline('contact', contactId, ctx.tenantId, 100),

    () => db.select({
      id: dealsTable.id,
      title: dealsTable.title,
      stage: dealStages.name,
      value: dealsTable.amount,
      close_date: dealsTable.closeDate,
      assigned_to: dealsTable.assignedTo,
      created_at: dealsTable.createdAt
    })
    .from(dealsTable)
    .leftJoin(dealStages, eq(dealStages.id, dealsTable.stageId))
    .where(and(
      eq(dealsTable.contactId, contactId),
      eq(dealsTable.tenantId, ctx.tenantId),
      sql`${dealsTable.deletedAt} IS NULL`
    ))
    .orderBy(desc(dealsTable.createdAt)),

    () => db.select({
      id: tasksTable.id,
      title: tasksTable.title,
      description: tasksTable.description,
      priority: tasksTable.priority,
      status: tasksTable.status,
      due_date: tasksTable.dueDate,
      completed: tasksTable.completed,
      completed_at: tasksTable.completedAt,
      assignee_name: usersTable.fullName
    })
    .from(tasksTable)
    .leftJoin(usersTable, eq(usersTable.id, tasksTable.assignedTo))
    .where(and(
      eq(tasksTable.contactId, contactId),
      eq(tasksTable.tenantId, ctx.tenantId),
      sql`${tasksTable.deletedAt} IS NULL`
    ))
    .orderBy(tasksTable.completed, tasksTable.dueDate),

    () => db.select({
      id: companiesTable.id,
      name: companiesTable.name
    })
    .from(companiesTable)
    .where(and(
      eq(companiesTable.tenantId, ctx.tenantId),
      sql`${companiesTable.deletedAt} IS NULL`
    ))
    .orderBy(companiesTable.name),

    () => db.select({
      user_id: tenantMembersTable.userId,
      full_name: usersTable.fullName
    })
    .from(tenantMembersTable)
    .innerJoin(usersTable, eq(usersTable.id, tenantMembersTable.userId))
    .where(and(
      eq(tenantMembersTable.tenantId, ctx.tenantId),
      eq(tenantMembersTable.status, 'active')
    )),

    async () => {
      const safe = async <T,>(p: Promise<T>, fallback: T): Promise<T> => p.catch(() => { billingFailed = true; return fallback; });
      // #2291: this block queries the tables directly (not via the fixed
      // /api/tenant/{orders,contracts} list routes), so each read needs its
      // own isNull(deletedAt) predicate — soft-deleted rows must not show on
      // a contact's 360 page.
      return Promise.all([
        safe(db.select().from(invoices).where(and(eq(invoices.contactId, contactId), eq(invoices.tenantId, ctx.tenantId), isNull(invoices.deletedAt))).orderBy(desc(invoices.createdAt)).limit(50), []),
        safe(db.select().from(orders).where(and(eq(orders.contactId, contactId), eq(orders.tenantId, ctx.tenantId), isNull(orders.deletedAt))).orderBy(desc(orders.createdAt)).limit(50), []),
        safe(db.select().from(contracts).where(and(eq(contracts.contactId, contactId), eq(contracts.tenantId, ctx.tenantId), isNull(contracts.deletedAt))).orderBy(desc(contracts.createdAt)).limit(50), []),
        safe(db.select().from(serviceSubscriptions).where(and(eq(serviceSubscriptions.contactId, contactId), eq(serviceSubscriptions.tenantId, ctx.tenantId), isNull(serviceSubscriptions.deletedAt))).orderBy(desc(serviceSubscriptions.createdAt)).limit(50), []),
        safe(db.select().from(quotes).where(and(eq(quotes.contactId, contactId), eq(quotes.tenantId, ctx.tenantId), isNull(quotes.deletedAt))).orderBy(desc(quotes.createdAt)).limit(50), []),
      ]);
    },

    () => db.select({
      id: callLogs.id,
      contactId: callLogs.contactId,
      direction: callLogs.direction,
      duration: callLogs.duration,
      notes: callLogs.notes,
      phoneNumber: callLogs.phoneNumber,
      recordedUrl: callLogs.recordedUrl,
      metadata: callLogs.metadata,
      createdAt: callLogs.createdAt,
      userName: usersTable.fullName,
    })
    .from(callLogs)
    .leftJoin(usersTable, eq(usersTable.id, callLogs.userId))
    .where(and(eq(callLogs.contactId, contactId), eq(callLogs.tenantId, ctx.tenantId), isNull(callLogs.deletedAt)))
    .orderBy(desc(callLogs.createdAt))
    .limit(50),

    // #1814: the customer's support tickets — surfaced as a Contact-360 tab so
    // support history is no longer siloed away in the Tickets section. Wrapped
    // in a fallback so a failure here never breaks the contact page.
    () => db.select({
      id: supportTickets.id,
      subject: supportTickets.subject,
      status: supportTickets.status,
      priority: supportTickets.priority,
      category: supportTickets.category,
      createdAt: supportTickets.createdAt,
    })
    .from(supportTickets)
    .where(and(
      eq(supportTickets.contactId, contactId),
      eq(supportTickets.tenantId, ctx.tenantId),
      isNull(supportTickets.deletedAt),
    ))
    .orderBy(desc(supportTickets.createdAt))
    .limit(50)
    .catch(() => { ticketsFailed = true; return []; }),

    // #1814: the contact's follow-ups (FK already existed but was never shown
    // on the record). Pending/overdue first so the "what's next" is obvious.
    () => db.select({
      id: followUps.id,
      title: followUps.title,
      description: followUps.description,
      dueDate: followUps.dueDate,
      status: followUps.status,
      missedDays: followUps.missedDays,
      completedAt: followUps.completedAt,
      assignee_name: usersTable.fullName,
    })
    .from(followUps)
    .leftJoin(usersTable, eq(usersTable.id, followUps.assignedTo))
    .where(and(
      eq(followUps.contactId, contactId),
      eq(followUps.tenantId, ctx.tenantId),
    ))
    .orderBy(desc(followUps.dueDate))
    .limit(50)
    .catch(() => { followUpsFailed = true; return []; }),
  ]);

  if (!contactResult.length) notFound();
  
  const contactRow = contactResult[0]!;
  // #1268 wave 6: the client contract is snake_case (it PATCHes the same keys
  // back to /api/tenant/contacts/[id], which reads v.first_name etc.). Map the
  // camelCase Drizzle row explicitly — spreading the row silently fed the
  // client undefined fields for every multi-word column.
  const c = contactRow.contact;
  const contact = {
    id: c.id,
    tenant_id: c.tenantId,
    created_by: c.createdBy,
    assigned_to: c.assignedTo,
    company_id: c.companyId,
    first_name: c.firstName,
    last_name: c.lastName,
    email: c.email,
    phone: c.phone,
    city: c.city,
    country: c.country,
    website: c.website,
    linkedin_url: c.linkedinUrl,
    tags: c.tags,
    notes: c.notes,
    lead_source: c.leadSource,
    lead_status: c.leadStatus,
    score: c.score,
    lifecycle_stage: c.lifecycleStage,
    custom_fields: c.customFields,
    is_archived: c.isArchived,
    do_not_contact: c.doNotContact,
    created_at: c.createdAt.toISOString(),
    updated_at: c.updatedAt?.toISOString() ?? '',
    company_name: contactRow.company_name,
    assigned_name: contactRow.assigned_name,
    created_by_name: contactRow.created_by_name,
  };

  // #1816: if this contact was created by converting a lead, resolve that lead
  // so the UI can show a "Converted from Lead →" back-link. The originating
  // lead id is stored in contacts.metadata.source_lead_id by lib/leads/convert.
  const sourceLeadId = (contactRow.contact.metadata as { source_lead_id?: string } | null)?.source_lead_id;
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

  const [invoicesList, ordersList, contractsList, subscriptionsList, quotesList] = billingData ?? [[], [], [], [], []];

  const permissions = {
    canEdit:   can(ctx, 'contacts.edit'),
    canDelete: can(ctx, 'contacts.delete'),
    canAssign: can(ctx, 'contacts.assign'),
  };

  return (
    <>
    <AIAssistant
      entityType="contact"
      entityId={contactId}
      canEdit={permissions.canEdit}
      contact={{
        first_name: contact.first_name,
        last_name: contact.last_name,
        company_name: contact.company_name,
        lead_status: contact.lead_status,
        score: contact.score,
        notes: contact.notes,
        tags: contact.tags,
      }}
    />
    <RecordVisit type="contact" id={contactId} label={`${contact.first_name ?? ''} ${contact.last_name ?? ''}`.trim() || contact.email} />
    <BreadcrumbLabel label={`${contact.first_name ?? ''} ${contact.last_name ?? ''}`.trim() || contact.email} />
    <RecordNextAction entityType="contact" entityId={contactId} contactId={contactId} contactEmail={contact.email ?? null} />
    <ContactDetailClient key={contactId}
      contact={contact}
      initialActivities={activities}
      deals={deals}
      tasks={tasks}
      companies={companies}
      teamMembers={teamMembers}
      permissions={permissions}
      userId={ctx.userId}
      invoices={invoicesList}
      orders={ordersList}
      contracts={contractsList}
      subscriptions={subscriptionsList}
      quotes={quotesList}
      callLogs={callLogsList}
      tickets={ticketsList}
      ticketsLoadFailed={ticketsFailed}
      billingLoadFailed={billingFailed}
      followUps={followUpsList}
      followUpsLoadFailed={followUpsFailed}
      sourceLead={sourceLead}
    />
    </>
  );

  });
}
