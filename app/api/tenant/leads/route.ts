/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { validateBody, validateQuery, readJsonBody, InvalidJsonBodyError } from '@/lib/api/validate';
import { apiFail } from '@/lib/api/api-envelope';
import { clientDbErrorResponse } from '@/lib/api/db-client-error';
import { createLeadSchema, leadQuerySchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm, can } from '@/lib/auth/middleware';
import { checkLimit, limitsEnforce, planLimitReachedResponse } from '@/lib/usage/middleware';
import { db } from '@/drizzle/db';
import { leads, users, companies, leadActivities, activities, contacts, tenants, plans } from '@/drizzle/schema';
import { eq, and, or, desc, sql, ilike, isNull, gte, lte, arrayContains, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { logAudit } from '@/lib/audit';
import { checkRateLimit } from '@/lib/rate-limit';
import { resolveOrCreateContactForLead } from '@/lib/contacts/resolve';
import { generateLeadOid, isLeadOidCollision } from '@/lib/leads/oid';
import { resolveAssignee } from '@/lib/assignment-resolver';
import { fireWebhooks } from '@/lib/webhooks';
import { logError } from '@/lib/errors-server';
import { createNotification } from '@/lib/notifications';
import { escapeLike } from '@/lib/api/sanitize-like';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantId } from '@/lib/api/strip-tenant-id';
import { enforceFieldRead, enforceFieldWrite, attachStrippedFields } from '@/lib/rbac/enforce';
import { getRecordGrantCondition } from '@/lib/rbac/record-scope';
import { stageLeadCreateResponse } from '@/lib/rbac/approval-producer';
import { lockTenantRow } from '@/lib/db/tenant-lock';

// Whitelist for sort columns to prevent SQL injection

 
 
const ALLOWED_SORT_COLUMNS: Record<string, PgColumn> = {
  'created_at': leads.createdAt,
  'updated_at': leads.updatedAt,
  'last_activity_at': leads.lastActivityAt,
  'first_name': leads.firstName,
  'last_name': leads.lastName,
  'email': leads.email,
  'company_name': leads.companyName,
  'lead_status': leads.leadStatus,
  'score': leads.score,
};

// GET /api/tenant/leads - List leads with filtering and pagination
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { searchParams } = new URL(request.url);

    // Validate & coerce all query params with zod rather than trusting raw input (#1083).
    const parsed = validateQuery(leadQuerySchema, {
      offset: searchParams.get('offset') ?? undefined,
      limit: searchParams.get('limit') ?? undefined,
      q: searchParams.get('q') ?? undefined,
      lead_status: searchParams.get('lead_status') ?? searchParams.get('status') ?? undefined,
      source: searchParams.get('source') ?? undefined,
      assigned_to: searchParams.get('assigned_to') ?? undefined,
      lifecycle_stage: searchParams.get('lifecycle_stage') ?? undefined,
      tags: searchParams.get('tags') ?? undefined,
      score_min: searchParams.get('score_min') ?? undefined,
      score_max: searchParams.get('score_max') ?? undefined,
      sort_by: searchParams.get('sort_by') ?? undefined,
      sort_order: searchParams.get('sort_order') ?? undefined,
    });
    if (parsed instanceof NextResponse) return parsed;

    const {
      offset, limit,
      lead_status: leadStatus = '',
      source = '',
      assigned_to: assignedTo = '',
      lifecycle_stage: lifecycleStage = '',
      tags: tagsParam = '',
      score_min: scoreMin,
      score_max: scoreMax,
    } = parsed.data;
    const q = parsed.data.q?.trim() ?? '';

    const sortByColumn = ALLOWED_SORT_COLUMNS[parsed.data.sort_by ?? 'created_at'] || leads.createdAt;
    const sortOrder = parsed.data.sort_order === 'ASC' ? sql`ASC` : sql`DESC`;

 
 
    const filters: SQL[] = [
      eq(leads.tenantId, ctx.tenantId),
      isNull(leads.deletedAt)
    ];

    if (!can(ctx, 'leads.view_all')) {
      const ownerScope = or(eq(leads.assignedTo, ctx.userId), eq(leads.createdBy, ctx.userId))!;
      const grantScope = await getRecordGrantCondition(ctx, 'leads', leads.id);
      filters.push(grantScope ? or(ownerScope, grantScope)! : ownerScope);
    }

    if (leadStatus) {
      filters.push(eq(leads.leadStatus, leadStatus));
    }
    if (assignedTo) {
      filters.push(eq(leads.assignedTo, assignedTo));
    }
    if (source) {
      filters.push(eq(leads.source, source));
    }
    if (lifecycleStage) {
      filters.push(eq(leads.lifecycleStage, lifecycleStage));
    }
    // Tags: comma-separated list; the lead must contain every requested tag (@>).
    const tagList = tagsParam
      ? tagsParam.split(',').map((t) => t.trim()).filter(Boolean)
      : [];
    if (tagList.length > 0) {
      filters.push(arrayContains(leads.tags, tagList));
    }
    if (scoreMin !== undefined) {
      filters.push(gte(leads.score, scoreMin));
    }
    if (scoreMax !== undefined) {
      filters.push(lte(leads.score, scoreMax));
    }

    if (q) {
      const searchWildcard = `%${escapeLike(q)}%`;
      filters.push(or(
        ilike(leads.firstName, searchWildcard),
        ilike(leads.lastName, searchWildcard),
        ilike(leads.email, searchWildcard),
        ilike(leads.phone, searchWildcard),
        ilike(leads.companyName, searchWildcard)
      )!);
    }

    const [countResult] = await db.select({ 
      count: sql<number>`count(*)::int` 
    })
    .from(leads)
    .where(and(...filters));

    const total = countResult?.count ?? 0;

    const rawData = await db.select({
      id: leads.id,
      firstName: leads.firstName,
      lastName: leads.lastName,
      email: leads.email,
      phone: leads.phone,
      title: leads.title,
      companyName: leads.companyName,
      companyId: leads.companyId,
      leadStatus: leads.leadStatus,
      leadSource: leads.source,
      score: leads.score,
      value: leads.value,
      budget: leads.budget,
      assignedTo: leads.assignedTo,
      createdAt: leads.createdAt,
      updatedAt: leads.updatedAt,
      tags: leads.tags,
      country: leads.country,
      city: leads.city,
      lifecycleStage: leads.lifecycleStage,
      authorityLevel: leads.authorityLevel,
      contactId: leads.contactId,
      assignedName: users.fullName,
      assignedAvatar: users.avatarUrl,
      companyDisplayName: companies.name
    })
    .from(leads)
    .leftJoin(users, eq(users.id, leads.assignedTo))
    .leftJoin(companies, eq(companies.id, leads.companyId))
    .where(and(...filters))
    .orderBy(sortOrder === sql`ASC` ? sortByColumn : desc(sortByColumn))
    .limit(limit)
    .offset(offset);

    // Map camelCase to snake_case for frontend compatibility
    // #2597 A2: project the list through the role's read restrictions.
    const data = await enforceFieldRead(ctx, 'leads', rawData.map(lead => ({
      id: lead.id,
      first_name: lead.firstName,
      last_name: lead.lastName,
      email: lead.email,
      phone: lead.phone,
      title: lead.title,
      company_name: lead.companyName,
      company_id: lead.companyId,
      lead_status: lead.leadStatus,
      lead_source: lead.leadSource,
      score: lead.score,
      value: lead.value,
      budget: lead.budget,
      assigned_to: lead.assignedTo,
      created_at: lead.createdAt,
      updated_at: lead.updatedAt,
      tags: lead.tags,
      country: lead.country,
      city: lead.city,
      lifecycle_stage: lead.lifecycleStage,
      authority_level: lead.authorityLevel,
      contact_id: lead.contactId,
      assigned_name: lead.assignedName,
      assigned_avatar: lead.assignedAvatar,
      company_display_name: lead.companyDisplayName,
    })));

    return NextResponse.json({
      data,
      total,
      limit,
      offset,
      hasMore: offset + data.length < total,
    });
 
 
  } catch (error) {
    await logError({ error, context: 'tenant/leads GET', requestMethod: 'GET' });
    return NextResponse.json({ error: 'Failed to fetch leads' }, { status: 500 });
  }
});

// POST /api/tenant/leads - Create a new lead
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'leads.create');
    if (deny) return deny;

    const limited = await checkRateLimit(request, { action: 'leads_create', max: 100, windowMinutes: 60 });
    if (limited) return limited;

    const overLimit = await checkLimit(ctx, 'leads');
    if (overLimit) return overLimit;

    const rawBody = await readJsonBody(request);
    // #2597 A2: drop keys the role may not write (STRIP, not 403) before the column map.
    const { body, stripped } = await enforceFieldWrite(ctx, 'leads', rawBody);
    const validated = validateBody(createLeadSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    if (v.email) {
      // #2618: the 409 used to embed the whole duplicate row (`duplicate:
      // existing` via select()), bypassing read restrictions. Clients only
      // consume is_duplicate/duplicate_id, so project to the id alone.
      const [existing] = await db.select({ id: leads.id })
        .from(leads)
        .where(and(
          eq(leads.tenantId, ctx.tenantId),
          sql`lower(${leads.email}) = lower(${v.email})`,
          isNull(leads.deletedAt)
        ))
        .limit(1);

      if (existing) {
        return NextResponse.json(
          { error: 'A lead with this email already exists', is_duplicate: true, duplicate_id: existing.id },
          { status: 409 }
        );
      }
    }

    // #3409: When intake will create a new contact, preflight checkLimit on contacts
    // records the violation and alerts the owner before opening the write transaction.
    if (!v.contact_id) {
      let isExistingContact = false;
      if (v.email) {
        const [existingContact] = await db.select({ id: contacts.id })
          .from(contacts)
          .where(and(
            eq(contacts.tenantId, ctx.tenantId),
            sql`lower(${contacts.email}) = lower(${v.email})`,
            isNull(contacts.deletedAt)
          ))
          .limit(1);
        if (existingContact) isExistingContact = true;
      }
      if (!isExistingContact) {
        const overContactLimit = await checkLimit(ctx, 'contacts');
        if (overContactLimit) return overContactLimit;
      }
    }

    // #2597 POST staging: a rule-matched create is held for approval. Dedup and
    // contact/lead quota preflights above have already run. Core replay only:
    // the staged lead keeps an explicit contact_id when one was supplied.
    const staged = await stageLeadCreateResponse(ctx, v, v);
    if (staged) return staged;

    // ── Workflow: every lead is attached to a contact at intake (one contact, many leads) ──
    // #2343: a lead_oid collision (idx_leads_tenant_oid) is a rare residual race; retry the whole create.
    // The tenant row is locked FIRST, the same order as every writer of it (lib/db/tenant-lock.ts).
    const createLeadTx = () => db.transaction(async (tx) => {
      await lockTenantRow(tx, ctx.tenantId);
      let lockedTenant: { currentContacts: number | null; maxContacts: number | null } | undefined;
      if (limitsEnforce(ctx)) {
        const [locked] = await tx
          .select({
            currentContacts: tenants.currentContacts,
            maxContacts: plans.maxContacts,
          })
          .from(tenants)
          .innerJoin(plans, eq(plans.id, tenants.planId))
          .where(eq(tenants.id, ctx.tenantId))
          .limit(1)
          .for('update');
        lockedTenant = locked;
      }

      let contactId: string;
      let companyId: string | null = null;
      let isNewContact = false;

      if (v.contact_id) {
        // User explicitly linked an existing contact
        contactId = v.contact_id;
        // Pull the company from the existing contact
        const [existingContact] = await db.select({ companyId: contacts.companyId })
          .from(contacts)
          .where(and(
            eq(contacts.id, v.contact_id),
            eq(contacts.tenantId, ctx.tenantId),
          ))
          .limit(1);
        companyId = existingContact?.companyId ?? null;
      } else {
        // Resolve-or-create the contact for this lead (email dedup).
        const resolve = await resolveOrCreateContactForLead(tx, ctx.tenantId, ctx.userId, {
          firstName: v.first_name,
          lastName: v.last_name,
          email: v.email,
          phone: v.phone,
          title: v.job_title,
          // An existing company id wins; otherwise the name is resolved-or-created.
          companyId: v.company_id || null,
          companyName: v.company,
          source: v.source,
          score: v.score,
          assignedTo: v.assigned_to || ctx.userId,
        });
        contactId = resolve.contactId;
        companyId = resolve.companyId;
        isNewContact = resolve.isNewContact;
      }

      // #3409: In-transaction quota admission check for new contact under FOR UPDATE lock.
      if (isNewContact && limitsEnforce(ctx)) {
        const projected = (lockedTenant?.currentContacts ?? 0) + 1;
        if (lockedTenant?.maxContacts != null && projected > lockedTenant.maxContacts) {
          return { admitted: false as const, limit: lockedTenant.maxContacts, actual: projected };
        }
      }

      // Generate human-readable lead OID (per tenant, per year)
      const leadOid = await generateLeadOid(tx, ctx.tenantId);

      // If the caller named an assignee, honour it. Otherwise start with the
      // creator and let the assignment engine (if a rule is configured) decide.
      const explicitAssignee =
        v.assigned_to && String(v.assigned_to).trim() ? String(v.assigned_to) : null;

      const [inserted] = await tx.insert(leads)
        .values({
          tenantId: ctx.tenantId,
          firstName: v.first_name,
          lastName: v.last_name || '',
          email: (v.email ?? '').toLowerCase(),
          phone: v.phone || null,
          title: v.job_title || null,
          companyName: v.company || null,
          companyId,
          source: v.source || 'website',
          leadStatus: v.status,
          score: v.score,
          country: null,
          state: null,
          city: null,
          address: null,
          postalCode: null,
          website: null,
          assignedTo: explicitAssignee || ctx.userId,
          createdBy: ctx.userId,
          tags: [],
          internalNotes: null,
          notes: v.notes || null,
          value: v.value != null ? String(v.value) : null,
          customFields: v.custom_fields,
          contactId,
          leadOid,
          productId: (v as { product_id?: string }).product_id || null,
          requestedProductId: v.requested_product_id || null,
          requestedServiceId: v.requested_service_id || null,
        })
        .returning();

      if (!inserted) throw new Error('Failed to create lead');
      // WF-03: run the auto-assignment engine only when the caller did not pick
      // an assignee. resolveAssignee never throws — a null result means "no rule
      // decided", and the creator (already set above) stands.
      if (!explicitAssignee) {
        const resolved = await resolveAssignee(tx, {
          tenantId: ctx.tenantId,
          entityType: 'lead',
          entityId: inserted.id,
          context: { location: null, skills: inserted.tags ?? null },
        });
        if (resolved && resolved.assignedTo !== inserted.assignedTo) {
          await tx.update(leads)
            .set({ assignedTo: resolved.assignedTo })
            .where(eq(leads.id, inserted.id));
          inserted.assignedTo = resolved.assignedTo;
        }
      }

      // Lead activity (legacy table for the lead detail page)
      await tx.insert(leadActivities).values({
        tenantId: ctx.tenantId,
        leadId: inserted.id,
        performedBy: ctx.userId,
        activityType: 'created',
        description: 'Lead created',
        activityData: { lead_oid: leadOid, contact_id: contactId, is_new_contact: isNewContact },
      });

      // Unified activities row so the lead shows up on the contact's system-events timeline
      await tx.insert(activities).values({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        contactId: contactId,
        entityType: 'lead',
        entityId: inserted.id,
        eventType: 'lead_created',
        action: 'create',
        description: `Lead ${leadOid} created${isNewContact ? ' (new contact)' : ' (linked to existing contact)'}`,
        metadata: { lead_oid: leadOid, lead_status: v.status, lead_source: v.source ?? 'website' },
      });

      return { admitted: true as const, lead: inserted };
    });

    let newLead: typeof leads.$inferSelect | undefined;
    const MAX_LEAD_CREATE_RETRIES = 3;
    for (let attempt = 0; attempt < MAX_LEAD_CREATE_RETRIES; attempt++) {
      try {
        const outcome = await createLeadTx();
        if (!outcome.admitted) {
          return planLimitReachedResponse('contacts', outcome.limit, outcome.actual);
        }
        newLead = outcome.lead;
        break;
      } catch (err: unknown) {
        if (isLeadOidCollision(err) && attempt < MAX_LEAD_CREATE_RETRIES - 1) continue;
        throw err;
      }
    }
    if (!newLead) {
      return NextResponse.json({ error: 'Failed to create lead' }, { status: 500 });
    }

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'create', entityType: 'lead', entityId: newLead.id,
      newData: { email: v.email, name: `${v.first_name} ${v.last_name ?? ''}`.trim() },
    });

    // Notify whoever ended up with the lead — whether the caller named them or
    // the assignment engine routed it — as long as it is not the creator.
    if (newLead.assignedTo && newLead.assignedTo !== ctx.userId) {
      createNotification({
        userId: newLead.assignedTo,
        tenantId: ctx.tenantId,
        type: 'contact_assigned',
        title: `New lead assigned: ${v.first_name} ${v.last_name ?? ''}`.trim(),
        entity_type: 'lead',
        entity_id: newLead.id,
        link: `/tenant/leads/${newLead.id}`,
      }).catch((err) => logError({ error: err, context: 'tenant/leads async side-effect' }));
    }

    fireWebhooks(ctx.tenantId, 'lead.created', { id: newLead.id, email: v.email }).catch((err) => logError({ error: err, context: 'tenant/leads fireWebhooks lead.created' }));

    const { scheduleLeadCreatedAutomation } = await import('@/lib/automation/lead-created');
    scheduleLeadCreatedAutomation({ tenantId: ctx.tenantId, userId: ctx.userId, lead: newLead })
      .catch((err) => logError({ error: err, context: 'tenant/leads scheduleAutomations lead.created' }));

    // #2597 A2: project the created lead through the read restrictions; #5061: the tenant key never leaves the API.
    const [created] = newLead ? await enforceFieldRead(ctx, 'leads', [newLead]) : [newLead];
    return attachStrippedFields(NextResponse.json({ data: stripTenantId(created as Record<string, unknown>) }, { status: 201 }), stripped);
  } catch (error) {
    if (error instanceof InvalidJsonBodyError) return NextResponse.json(apiFail('INVALID_JSON_BODY', 'Invalid JSON body'), { status: 400 });
    // #5476: a contact/company id from another workspace (or one that doesn't
    // exist) is refused by the tenant-scoped FK as 23503. That is the caller's
    // input, so answer 400 like the other link routes instead of a paged 500.
    const clientErr = clientDbErrorResponse(error, 'POST');
    if (clientErr) return clientErr;
    await logError({ error, context: 'tenant/leads POST', requestMethod: 'POST' });
    return NextResponse.json({ error: 'Failed to create lead' }, { status: 500 });
  }
});
