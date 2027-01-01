/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Reports & Export API
 * Generates report data for various CRM entities
 */
import { apiError } from '@/lib/api-error';

import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { 
  contacts, 
  deals, 
  tasks, 
  activities, 
  leads, 
  companies, 
  dealStages, 
  users 
} from '@/drizzle/schema';
import { eq, and, isNull, gte, desc, sql, count, sum } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { ownerScope } from '@/lib/api/owner-scope';
import { notArchived } from '@/lib/api/deals-archive-filter';
import { enforceFieldRead } from '@/lib/rbac/enforce';
import { activityOwnerScope } from '@/lib/reports/activity-scope';
import { unreadableFields } from '@/lib/reports/report-access';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'reports.view');
    if (deny) return deny;

    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type') || 'contacts';
    const days = parseInt(searchParams.get('days') || '30');
    
    const dateLimit = days > 0 ? new Date(Date.now() - days * 24 * 60 * 60 * 1000) : null;

    // Finder2 #3: every case is narrowed the way the entity's own list route
    // narrows it (owner scope by `<entity>.view_all`, archived rows hidden) and
    // its rows go through the role's field rules. `and()` skips an undefined
    // scope, so a view_all holder's query is unchanged.
    const scopes = {
      contacts: ownerScope(ctx, 'contacts.view_all', contacts),
      deals: ownerScope(ctx, 'deals.view_all', deals),
      tasks: ownerScope(ctx, 'tasks.view_all', tasks),
      leads: ownerScope(ctx, 'leads.view_all', leads),
      companies: ownerScope(ctx, 'companies.view_all', companies),
      activities: activityOwnerScope(ctx),
    };

    switch (type) {
      case 'contacts': {
        const filters = [
          eq(contacts.tenantId, ctx.tenantId),
          isNull(contacts.deletedAt),
          eq(contacts.isArchived, false)
        ];
        if (scopes.contacts) filters.push(scopes.contacts);
        if (dateLimit) filters.push(gte(contacts.createdAt, dateLimit));

        const data = await db
          .select({
            id: contacts.id,
            first_name: contacts.firstName,
            last_name: contacts.lastName,
            email: contacts.email,
            phone: contacts.phone,
            job_title: contacts.jobTitle,
            lead_status: contacts.leadStatus,
            lead_source: contacts.leadSource,
            score: contacts.score,
            lifecycle_stage: contacts.lifecycleStage,
            company_name: companies.name,
            city: contacts.city,
            country: contacts.country,
            created_at: contacts.createdAt,
          })
          .from(contacts)
          .leftJoin(companies, eq(companies.id, contacts.companyId))
          .where(and(...filters))
          .orderBy(desc(contacts.createdAt))
          .limit(500);

        return NextResponse.json({ data: await enforceFieldRead(ctx, 'contacts', data) });
      }

      case 'deals': {
        const filters = [
          eq(deals.tenantId, ctx.tenantId),
          isNull(deals.deletedAt),
          notArchived(),
        ];
        if (scopes.deals) filters.push(scopes.deals);
        if (dateLimit) filters.push(gte(deals.createdAt, dateLimit));

        const data = await db
          .select({
            id: deals.id,
            title: deals.title,
            value: deals.amount,
            stage: dealStages.name,
            probability: sql<number>`0`, // Probability not directly in deals table in new schema
            close_date: deals.closeDate,
            created_at: deals.createdAt,
            first_name: contacts.firstName,
            last_name: contacts.lastName,
            company_name: companies.name,
          })
          .from(deals)
          .leftJoin(contacts, eq(contacts.id, deals.contactId))
          .leftJoin(companies, eq(companies.id, deals.companyId))
          .leftJoin(dealStages, eq(dealStages.id, deals.stageId))
          .where(and(...filters))
          .orderBy(desc(deals.createdAt))
          .limit(500);

        return NextResponse.json({ data: await enforceFieldRead(ctx, 'deals', data) });
      }

      case 'tasks': {
        const filters = [
          eq(tasks.tenantId, ctx.tenantId),
          isNull(tasks.deletedAt)
        ];
        if (scopes.tasks) filters.push(scopes.tasks);
        if (dateLimit) filters.push(gte(tasks.createdAt, dateLimit));

        const data = await db
          .select({
            id: tasks.id,
            title: tasks.title,
            description: tasks.description,
            priority: tasks.priority,
            due_date: tasks.dueDate,
            completed: sql<boolean>`${tasks.status} = 'completed'`,
            created_at: tasks.createdAt,
            first_name: contacts.firstName,
            last_name: contacts.lastName,
            assigned_to: users.fullName,
          })
          .from(tasks)
          .leftJoin(contacts, eq(contacts.id, tasks.contactId))
          .leftJoin(users, eq(users.id, tasks.assignedTo))
          .where(and(...filters))
          .orderBy(desc(tasks.createdAt))
          .limit(500);

        return NextResponse.json({ data: await enforceFieldRead(ctx, 'tasks', data) });
      }

      case 'activities': {
        const filters = [
          eq(activities.tenantId, ctx.tenantId),
          isNull(activities.deletedAt),
        ];
        if (scopes.activities) filters.push(scopes.activities);
        if (dateLimit) filters.push(gte(activities.createdAt, dateLimit));

        const data = await db
          .select({
            id: activities.id,
            action: activities.action,
            description: activities.description,
            created_at: activities.createdAt,
            user_name: users.fullName,
          })
          .from(activities)
          .leftJoin(users, eq(users.id, activities.userId))
          .where(and(...filters))
          .orderBy(desc(activities.createdAt))
          .limit(500);

        return NextResponse.json({ data });
      }

      case 'leads': {
        const filters = [
          eq(leads.tenantId, ctx.tenantId),
          isNull(leads.deletedAt)
        ];
        if (scopes.leads) filters.push(scopes.leads);
        if (dateLimit) filters.push(gte(leads.createdAt, dateLimit));

        const data = await db
          .select({
            id: leads.id,
            first_name: leads.firstName,
            last_name: leads.lastName,
            email: leads.email,
            phone: leads.phone,
            title: leads.title,
            company_name: leads.companyName,
            lead_status: leads.leadStatus,
            lead_source: leads.source,
            score: leads.score,
            created_at: leads.createdAt,
          })
          .from(leads)
          .where(and(...filters))
          .orderBy(desc(leads.createdAt))
          .limit(500);

        return NextResponse.json({ data: await enforceFieldRead(ctx, 'leads', data) });
      }

      case 'companies': {
        const filters = [
          eq(companies.tenantId, ctx.tenantId),
          isNull(companies.deletedAt)
        ];
        if (scopes.companies) filters.push(scopes.companies);
        if (dateLimit) filters.push(gte(companies.createdAt, dateLimit));

        const data = await db
          .select({
            id: companies.id,
            name: companies.name,
            industry: companies.industry,
            size: companies.companySize,
            phone: companies.phone,
            website: companies.website,
            address: companies.address,
            created_at: companies.createdAt,
          })
          .from(companies)
          .where(and(...filters))
          .orderBy(desc(companies.createdAt))
          .limit(500);

        return NextResponse.json({ data: await enforceFieldRead(ctx, 'companies', data) });
      }

      case 'summary': {
        const [
          contactsRes,
          leadsRes,
          dealsRes,
          tasksRes,
          companiesRes,
          activitiesRes
        ] = await Promise.all([
          db.select({ count: count() }).from(contacts).where(and(
            eq(contacts.tenantId, ctx.tenantId),
            isNull(contacts.deletedAt),
            eq(contacts.isArchived, false),
            scopes.contacts,
            dateLimit ? gte(contacts.createdAt, dateLimit) : sql`true`
          )),
          db.select({ count: count() }).from(leads).where(and(
            eq(leads.tenantId, ctx.tenantId),
            isNull(leads.deletedAt),
            scopes.leads,
            dateLimit ? gte(leads.createdAt, dateLimit) : sql`true`
          )),
          db.select({ count: count(), totalValue: sum(sql`CAST(${deals.amount} AS NUMERIC)`) })
            .from(deals)
            .where(and(
              eq(deals.tenantId, ctx.tenantId),
              isNull(deals.deletedAt),
              notArchived(),
              scopes.deals,
              dateLimit ? gte(deals.createdAt, dateLimit) : sql`true`
            )),
          db.select({ count: count() }).from(tasks).where(and(
            eq(tasks.tenantId, ctx.tenantId),
            isNull(tasks.deletedAt),
            scopes.tasks,
            dateLimit ? gte(tasks.createdAt, dateLimit) : sql`true`
          )),
          db.select({ count: count() }).from(companies).where(and(
            eq(companies.tenantId, ctx.tenantId),
            isNull(companies.deletedAt),
            scopes.companies,
            dateLimit ? gte(companies.createdAt, dateLimit) : sql`true`
          )),
          db.select({ count: count() }).from(activities).where(and(
            eq(activities.tenantId, ctx.tenantId),
            isNull(activities.deletedAt),
            scopes.activities,
            dateLimit ? gte(activities.createdAt, dateLimit) : sql`true`
          )),
        ]);

        // Finder2 #3: the pipeline total is a sum of `amount`; a role that cannot
        // read amount does not get it.
        const amountHidden = (await unreadableFields(ctx, 'deals', ['amount'])).length > 0;
        const summary = {
          contacts: contactsRes[0]?.count ?? 0,
          leads: leadsRes[0]?.count ?? 0,
          deals: dealsRes[0]?.count ?? 0,
          ...(amountHidden ? {} : { deal_value: parseFloat(dealsRes[0]?.totalValue ?? '0') }),
          tasks: tasksRes[0]?.count ?? 0,
          companies: companiesRes[0]?.count ?? 0,
          activities: activitiesRes[0]?.count ?? 0,
        };
        return NextResponse.json({ data: [summary] });
      }

      default:
        return NextResponse.json({ error: 'Unknown report type' }, { status: 400 });
    }
 
 
  } catch (err) {
    void logError({ error: err, context: 'tenant/reports GET' });
    return apiError(err);
  }
});
