/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, deals, companies, tasks, leads, dealStages } from '@/drizzle/schema';
import { eq, and, or, gte, lte, desc, sql, inArray, isNull, type SQL, type SQLWrapper } from 'drizzle-orm';
import { checkRateLimit } from '@/lib/rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { advancedSearchSchema } from '@/lib/api/schemas/api-c-1';
import { ownerScope } from '@/lib/api/owner-scope';
import { notArchived } from '@/lib/api/deals-archive-filter';
import { withApiRoute } from '@/lib/api/with-api-route';
import { enforceFieldRead } from '@/lib/rbac/enforce';

// Postgres' default LIKE escape character is a backslash, and this database runs
// with standard_conforming_strings=on, so the `ESCAPE '\\'` clause every ILIKE
// here used to carry was a *two*-character string and Postgres rejected it with
// 22019 "invalid escape string". Any advanced search that included a `query`
// threw — which is to say advanced search did not work at all. The clause is
// gone (the default backslash does the same job) and the wildcards the user
// typed are escaped here, so a search for "50%" means "50%" rather than
// "everything starting with 50".
function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/**
 * Advanced Search API — Multi-field filtering with pagination
 *
 * Body: {
 *   query?: string,          // Free text (searches across name, email, phone)
 *   type: 'contacts' | 'leads' | 'deals' | 'companies' | 'tasks',
 *   filters: {
 *     status?: string[],     // lead_status values
 *     stage?: string[],      // deal stages
 *     source?: string[],     // lead source
 *     industry?: string[],   // company industry
 *     priority?: string[],   // task priority
 *     dateFrom?: string,     // ISO date (created_at >=)
 *     dateTo?: string,       // ISO date (created_at <=)
 *     valueMin?: number,     // deal value min
 *     valueMax?: number,     // deal value max
 *     assignedTo?: string,   // user ID
 *     tags?: string[],       // tag names
 *     companyId?: string,    // filter contacts by company
 *   },
 *   sort?: { field: string, dir: 'asc' | 'desc' },
 *   page?: number,
 *   limit?: number,
 * }
 */
/** #3402 — ownerScope narrows rows but does not stop a role that may not view an entity; the list/detail routes already ask for `<entity>.view`. */
const SEARCH_VIEW_PERMISSION: Record<string, string> = {
  contacts: 'contacts.view', leads: 'leads.view', deals: 'deals.view',
  companies: 'companies.view', tasks: 'tasks.view',
};

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const limited = await checkRateLimit(request, { action: 'advanced-search', max: 30, windowMinutes: 1 });
    if (limited) return limited;

    const validated = validateBody(advancedSearchSchema, await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;
    const {
      query: q,
      type,
      filters,
      page,
      limit: rawLimit,
    } = validated.data;

    // #3402 — an unknown `type` still takes the existing 400 branch below;
    // only a known entity is gated, with the same permission its list route uses.
    const viewPermission = SEARCH_VIEW_PERMISSION[type as string];
    if (viewPermission) {
      const denied = requirePerm(ctx, viewPermission);
      if (denied) return denied;
    }

    const limit = Math.min(100, Math.max(1, rawLimit));
    const offset = (Math.max(1, page) - 1) * limit;
    const tid = ctx.tenantId;
    const pattern = q ? likePattern(String(q)) : null;

    // #2690 — this route is the Filters panel beside the search box that #2686
    // narrowed, and it had none of the three predicates every list carries: the
    // `<entity>.view_all` owner scope, the archive filter, and (for tasks and
    // companies) the tombstone. A `sales_rep` whose contacts page, export,
    // dashboard and search box all refuse another rep's rows got those rows,
    // plus retired and trashed ones, from here. `ownerScope` returns `undefined`
    // for a `view_all` holder and `and()` skips it, so a manager's read is
    // byte-identical to what this file did before.
    const contactScope = ownerScope(ctx, 'contacts.view_all', contacts);
    const leadScope = ownerScope(ctx, 'leads.view_all', leads);
    const dealScope = ownerScope(ctx, 'deals.view_all', deals);
    const taskScope = ownerScope(ctx, 'tasks.view_all', tasks);

    let data: Record<string, unknown>[] = [];
    let total = 0;

    switch (type) {
      case 'contacts': {
        const conditions: SQL[] = [
          eq(contacts.tenantId, tid),
          sql`${contacts.deletedAt} IS NULL`,
          // An archived contact is out of the working set: the list hides it
          // (app/api/tenant/contacts/route.ts:54), and so do search (#2684) and
          // the export (#2677). (#2690)
          eq(contacts.isArchived, false),
        ];
        // `and()` skips an undefined argument, which is how a `view_all` holder
        // keeps the tenant-wide read this file had before.
        if (contactScope) conditions.push(contactScope);

        if (pattern) {
          conditions.push(or(
            sql`${contacts.firstName} ILIKE ${pattern}`,
            sql`${contacts.lastName} ILIKE ${pattern}`,
            sql`${contacts.email} ILIKE ${pattern}`,
            sql`${contacts.phone} ILIKE ${pattern}`,
            sql`(${contacts.firstName} || ' ' || ${contacts.lastName}) ILIKE ${pattern}`
          )!);
        }
        if (filters.status?.length) {
          conditions.push(inArray(contacts.leadStatus, filters.status));
        }
        // `source` is one of the two pickers this type offers, and the route
        // never read it — selecting a source narrowed the result list on screen
        // and then returned the unfiltered set.
        if (filters.source?.length) {
          conditions.push(inArray(contacts.leadSource, filters.source));
        }
        if (filters.dateFrom) {
          conditions.push(gte(contacts.createdAt, new Date(filters.dateFrom)));
        }
        if (filters.dateTo) {
          conditions.push(lte(contacts.createdAt, new Date(filters.dateTo)));
        }
        if (filters.companyId) {
          conditions.push(eq(contacts.companyId, filters.companyId));
        }

        const where = and(...conditions);

        const [rows, countResult] = await Promise.all([
          db.select({
            id: contacts.id,
            firstName: contacts.firstName,
            lastName: contacts.lastName,
            email: contacts.email,
            phone: contacts.phone,
            leadStatus: contacts.leadStatus,
            leadSource: contacts.leadSource,
            companyId: contacts.companyId,
            createdAt: contacts.createdAt,
          })
            .from(contacts)
            .where(where)
            .orderBy(desc(contacts.updatedAt))
            .limit(limit)
            .offset(offset),
          db.select({ count: sql<number>`count(*)::int` })
            .from(contacts)
            .where(where),
        ]);

        data = rows.map(r => ({
          id: r.id,
          first_name: r.firstName,
          last_name: r.lastName,
          email: r.email,
          phone: r.phone,
          lead_status: r.leadStatus,
          lead_source: r.leadSource,
          company_id: r.companyId,
          created_at: r.createdAt,
        }));
        total = countResult[0]?.count ?? 0;
        break;
      }

      case 'deals': {
        const conditions: SQL[] = [
          eq(deals.tenantId, tid),
          sql`${deals.deletedAt} IS NULL`,
          // Deals are archived through metadata, not a column (#2684).
          notArchived(),
        ];
        if (dealScope) conditions.push(dealScope);

        if (pattern) {
          conditions.push(sql`${deals.title} ILIKE ${pattern}`);
        }
        if (filters.stage?.length) {
          // deals.stage_id is a uuid; the stage picker sends stage *names*.
          // Binding those names to stage_id made Postgres throw 22P02
          // ("invalid input syntax for type uuid") on every stage filter, so
          // resolve them through this tenant's deal_stages. The comparison is
          // case-insensitive because the provisioned rows are capitalised
          // ("Won") while the option values are lowercase ("won"); an exact
          // match would quietly return nothing.
          const names: string[] = (filters.stage as unknown[]).map((s) => String(s).toLowerCase());
          conditions.push(sql`${deals.stageId} in (
            select ds.id from deal_stages ds
            where ds.tenant_id = ${tid}
              and lower(ds.name) in (${sql.join(names.map((n: string) => sql`${n}`), sql`, `)})
          )`);
        }
        if (filters.valueMin !== undefined) {
          conditions.push(gte(deals.amount, String(filters.valueMin)));
        }
        if (filters.valueMax !== undefined) {
          conditions.push(lte(deals.amount, String(filters.valueMax)));
        }
        if (filters.dateFrom) {
          conditions.push(gte(deals.createdAt, new Date(filters.dateFrom)));
        }
        if (filters.dateTo) {
          conditions.push(lte(deals.createdAt, new Date(filters.dateTo)));
        }

        const where = and(...conditions);

        const [rows, countResult] = await Promise.all([
          db.select({
            id: deals.id,
            title: deals.title,
            amount: deals.amount,
            stageId: deals.stageId,
            // #2838: this field used to carry the stage *id* under the name
            // `stage`, which is the key the search page's stage chip reads. The
            // typeahead route (`app/api/tenant/search/route.ts:120`) returns
            // `dealStages.name` for it, and both answers now render through one
            // component — so a uuid here would have been printed as a label.
            stageName: dealStages.name,
            metadata: deals.metadata,
            closeDate: deals.closeDate,
            createdAt: deals.createdAt,
          })
            .from(deals)
            .leftJoin(dealStages, eq(dealStages.id, deals.stageId))
            .where(where)
            .orderBy(desc(deals.updatedAt))
            .limit(limit)
            .offset(offset),
          db.select({ count: sql<number>`count(*)::int` })
            .from(deals)
            .where(where),
        ]);

        data = rows.map(r => ({
          id: r.id,
          title: r.title,
          value: r.amount,
          stage: r.stageName,
          probability: null,
          close_date: r.closeDate,
          created_at: r.createdAt,
        }));
        total = countResult[0]?.count ?? 0;
        break;
      }

      case 'leads': {
        // The type picker offers Leads and its own docblock listed it, but this
        // switch had no leads case, so leads fell through to `default` and
        // every leads search answered 400 "Invalid type".
        const conditions: SQLWrapper[] = [
          eq(leads.tenantId, tid),
          sql`${leads.deletedAt} IS NULL`,
        ];
        // Leads' `is_archived` is filtered by no list (#2684 left it alone for
        // the same reason), so this route does not invent a rule for it either.
        if (leadScope) conditions.push(leadScope);

        if (pattern) {
          conditions.push(or(
            sql`${leads.firstName} ILIKE ${pattern}`,
            sql`${leads.lastName} ILIKE ${pattern}`,
            sql`${leads.email} ILIKE ${pattern}`,
            sql`${leads.phone} ILIKE ${pattern}`,
            sql`${leads.companyName} ILIKE ${pattern}`
          )!);
        }
        if (filters.status?.length) {
          conditions.push(inArray(leads.leadStatus, filters.status));
        }
        if (filters.source?.length) {
          conditions.push(inArray(leads.source, filters.source));
        }
        if (filters.dateFrom) {
          conditions.push(gte(leads.createdAt, new Date(filters.dateFrom)));
        }
        if (filters.dateTo) {
          conditions.push(lte(leads.createdAt, new Date(filters.dateTo)));
        }

        const where = and(...conditions);

        const [rows, countResult] = await Promise.all([
          db.select({
            id: leads.id,
            firstName: leads.firstName,
            lastName: leads.lastName,
            email: leads.email,
            phone: leads.phone,
            companyName: leads.companyName,
            leadStatus: leads.leadStatus,
            leadSource: leads.source,
            score: leads.score,
            createdAt: leads.createdAt,
          })
            .from(leads)
            .where(where)
            .orderBy(desc(leads.updatedAt))
            .limit(limit)
            .offset(offset),
          db.select({ count: sql<number>`count(*)::int` })
            .from(leads)
            .where(where),
        ]);

        data = rows.map(r => ({
          id: r.id,
          first_name: r.firstName,
          last_name: r.lastName,
          email: r.email,
          phone: r.phone,
          company_name: r.companyName,
          lead_status: r.leadStatus,
          lead_source: r.leadSource,
          score: r.score,
          created_at: r.createdAt,
        }));
        total = countResult[0]?.count ?? 0;
        break;
      }

      case 'companies': {
        const conditions: SQL[] = [
          eq(companies.tenantId, tid),
          // The list filters the tombstone (app/api/tenant/companies/route.ts:41)
          // and this branch did not, so trashed companies came back as live.
          // No owner predicate: `companies.view_all` is enforced nowhere (#2597),
          // and narrowing only here would make search stricter than the list.
          isNull(companies.deletedAt),
        ];

        if (pattern) {
          conditions.push(or(
            sql`${companies.name} ILIKE ${pattern}`,
            sql`${companies.domain} ILIKE ${pattern}`
          )!);
        }
        if (filters.industry?.length) {
          conditions.push(inArray(companies.industry, filters.industry));
        }
        if (filters.dateFrom) {
          conditions.push(gte(companies.createdAt, new Date(filters.dateFrom)));
        }
        if (filters.dateTo) {
          conditions.push(lte(companies.createdAt, new Date(filters.dateTo)));
        }

        const where = and(...conditions);

        const [rows, countResult] = await Promise.all([
          db.select({
            id: companies.id,
            name: companies.name,
            domain: companies.domain,
            industry: companies.industry,
            size: companies.companySize,
            // #2838: the search page prints "{n} contacts" for every company
            // row, from either endpoint. The typeahead route counts them
            // (app/api/tenant/search/route.ts:153) with the same live-row rule
            // the contacts list uses; this branch returned no such field at
            // all, so filtered company rows rendered "undefined contacts".
            contact_count: sql<number>`(SELECT count(*)::int FROM ${contacts}
              WHERE ${contacts.companyId} = ${companies.id}
                AND ${contacts.deletedAt} IS NULL
                AND ${contacts.isArchived} = false)`,
            createdAt: companies.createdAt,
          })
            .from(companies)
            .where(where)
            .orderBy(desc(companies.updatedAt))
            .limit(limit)
            .offset(offset),
          db.select({ count: sql<number>`count(*)::int` })
            .from(companies)
            .where(where),
        ]);

        data = rows.map(r => ({
          id: r.id,
          name: r.name,
          domain: r.domain,
          industry: r.industry,
          size: r.size,
          contact_count: r.contact_count,
          created_at: r.createdAt,
        }));
        total = countResult[0]?.count ?? 0;
        break;
      }

      case 'tasks': {
        const conditions: SQL[] = [
          eq(tasks.tenantId, tid),
          // tasks/route.ts:35 hides soft-deleted rows; this branch did not.
          isNull(tasks.deletedAt),
        ];
        if (taskScope) conditions.push(taskScope);

        if (pattern) {
          conditions.push(sql`${tasks.title} ILIKE ${pattern}`);
        }
        if (filters.priority?.length) {
          conditions.push(inArray(tasks.priority, filters.priority));
        }
        if (filters.dateFrom) {
          conditions.push(gte(tasks.createdAt, new Date(filters.dateFrom)));
        }
        if (filters.dateTo) {
          conditions.push(lte(tasks.createdAt, new Date(filters.dateTo)));
        }

        const where = and(...conditions);

        const [rows, countResult] = await Promise.all([
          db.select({
            id: tasks.id,
            title: tasks.title,
            priority: tasks.priority,
            completed: tasks.completed,
            dueDate: tasks.dueDate,
            createdAt: tasks.createdAt,
          })
            .from(tasks)
            .where(where)
            .orderBy(desc(tasks.createdAt))
            .limit(limit)
            .offset(offset),
          db.select({ count: sql<number>`count(*)::int` })
            .from(tasks)
            .where(where),
        ]);

        data = rows.map(r => ({
          id: r.id,
          title: r.title,
          priority: r.priority,
          completed: r.completed,
          due_date: r.dueDate,
          created_at: r.createdAt,
        }));
        total = countResult[0]?.count ?? 0;
        break;
      }

      default:
        return NextResponse.json({ error: 'Invalid type' }, { status: 400 });
    }

    // #2597: project fields through caller's role restrictions
    const projectedData = await enforceFieldRead(ctx, type, data);

    return NextResponse.json({
      data: projectedData,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasMore: offset + data.length < total,
      },
    });
 
 
  } catch (err) {
    return apiError(err);
  }
});
