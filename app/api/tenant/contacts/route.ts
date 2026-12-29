/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { fireWebhooks } from '@/lib/webhooks';
import { apiError } from '@/lib/api-error';
import { validateBody, validateQuery, readJsonBody } from '@/lib/api/validate';
import { createContactSchema, contactQuerySchema } from '@/lib/api/schemas';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm, type AuthContext } from '@/lib/auth/middleware';
import { withApiRoute } from '@/lib/api/with-api-route';
import { checkLimit, limitsEnforce, planLimitReachedResponse } from '@/lib/usage/middleware';
import { db } from '@/drizzle/db';
import { contacts, companies, users, tenants, activities, plans } from '@/drizzle/schema';
import { eq, and, or, desc, sql, ilike, isNull } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { checkRateLimit } from '@/lib/rate-limit';
import { logError } from '@/lib/errors-server';
import { invalidateWidgetCache } from '@/lib/dashboard/widget-cache';
import { escapeLike } from '@/lib/api/sanitize-like';
import { cachedListCount, buildFilterKey } from '@/lib/api/list-count';
import { invalidateTenantCache } from '@/lib/cache/index';
import { enforceFieldRead, enforceFieldWrite, attachStrippedFields } from '@/lib/rbac/enforce';
import { getRecordGrantCondition } from '@/lib/rbac/record-scope';
import { stageContactCreateResponse } from '@/lib/rbac/approval-producer';
import { syncCalculatedFields } from '@/lib/formula/sync';
import { lockTenantRow } from '@/lib/db/tenant-lock';

 
 
function canViewAll(ctx: AuthContext) {
  return ctx.isAdmin || ctx.permissions?.['all'] || ctx.permissions?.['contacts.view_all'];
}

// #1615: withApiRoute pins ONE connection for the whole handler body so the
// auth check's setTenantContext() and every db query below (count + list) share
// it and RLS stays enforced on the pinned connection. No-op under PgBouncer.
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { searchParams } = new URL(request.url);
    const query = validateQuery(contactQuerySchema, {
      offset: searchParams.get('offset') ?? undefined,
      limit: searchParams.get('limit') ?? undefined,
      q: searchParams.get('q') ?? undefined,
      lead_status: searchParams.get('lead_status') ?? undefined,
      company_id: searchParams.get('company_id') ?? undefined,
    });
    if (query instanceof NextResponse) return query;
    const { offset, limit, q, company_id } = query.data;
    const leadStatus = searchParams.get('lead_status');

    const filters = [
      eq(contacts.tenantId, ctx.tenantId),
      eq(contacts.isArchived, false),
      isNull(contacts.deletedAt),
    ];

    if (!canViewAll(ctx)) {
      const ownerScope = or(eq(contacts.assignedTo, ctx.userId), eq(contacts.createdBy, ctx.userId))!;
      const grantScope = await getRecordGrantCondition(ctx, 'contacts', contacts.id);
      filters.push(grantScope ? or(ownerScope, grantScope)! : ownerScope);
    }

    if (leadStatus) filters.push(eq(contacts.leadStatus, leadStatus));
    if (company_id) filters.push(eq(contacts.companyId, company_id));

    if (q) {
      const safeQ = escapeLike(q);
      filters.push(or(
        ilike(contacts.firstName, `%${safeQ}%`),
        ilike(contacts.lastName, `%${safeQ}%`),
        ilike(contacts.email, `%${safeQ}%`),
        ilike(contacts.phone, `%${safeQ}%`),
        ilike(companies.name, `%${safeQ}%`)
      )!);
    }

    // F2 (#1544): an exact filtered count(*) is O(matching-rows) and dominated
    // page-load cost at scale. Memoise it briefly per (tenant, filters) so
    // pagination/rapid re-fetch reuse it instead of re-scanning. Short TTL keeps
    // the total fresh within seconds; correctness is unaffected (fallback runs
    // the query directly if the cache is down).
    const total = await cachedListCount(
      ctx.tenantId,
      'contacts',
      buildFilterKey({ q, leadStatus, company_id }),
      async () => {
        const [countResult] = await db.select({ count: sql<number>`count(*)::int` })
          .from(contacts)
          .leftJoin(companies, eq(companies.id, contacts.companyId))
          .where(and(...filters));
        return countResult?.count ?? 0;
      },
    );

    const data = await db.select({
      id: contacts.id,
      tenantId: contacts.tenantId,
      companyId: contacts.companyId,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      phone: contacts.phone,
      jobTitle: contacts.jobTitle,
      leadStatus: contacts.leadStatus,
      leadSource: contacts.leadSource,
      score: contacts.score,
      city: contacts.city,
      country: contacts.country,
      tags: contacts.tags,
      customFields: contacts.customFields,
      createdAt: contacts.createdAt,
      updatedAt: contacts.updatedAt,
      companyName: companies.name,
      assignedName: users.fullName,
    })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .leftJoin(users, eq(users.id, contacts.assignedTo))
    .where(and(...filters))
    .orderBy(desc(contacts.createdAt))
    .limit(limit)
    .offset(offset);

    // Map camelCase to snake_case for frontend compatibility
    const response = {
      // #2597 A2: project the list through the role's read restrictions.
      data: await enforceFieldRead(ctx, 'contacts', data.map(c => ({
        id: c.id,
        tenant_id: c.tenantId,
        company_id: c.companyId,
        first_name: c.firstName,
        last_name: c.lastName,
        email: c.email,
        phone: c.phone,
        job_title: c.jobTitle,
        lead_status: c.leadStatus,
        lead_source: c.leadSource,
        score: c.score,
        city: c.city,
        country: c.country,
        tags: c.tags,
        custom_fields: c.customFields,
        created_at: c.createdAt,
        updated_at: c.updatedAt,
        company_name: c.companyName,
        assigned_name: c.assignedName,
      }))),
      total, offset, limit,
    };
    return NextResponse.json(response);
  

  } catch (err) {
    await logError({ error: err, context: 'tenant/contacts GET', requestMethod: 'GET' });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const limited = await checkRateLimit(request, { action:'contacts_create', max:100, windowMinutes:60 });
    if (limited) return limited;

    const deny = requirePerm(ctx, 'contacts.create');
    if (deny) return deny;

    const rawBody = await readJsonBody(request);
    // #2597 A2: drop keys the role may not write (STRIP, not 403) before they
    // reach the column map.
    const { body, stripped } = await enforceFieldWrite(ctx, 'contacts', rawBody);
    const validated = validateBody(createContactSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Check for duplicate email
    if (v.email) {
      const [existing] = await db.select()
        .from(contacts)
        .where(
          and(
            eq(contacts.tenantId, ctx.tenantId),
            eq(contacts.email, v.email.toLowerCase()),
            eq(contacts.isArchived, false),
            isNull(contacts.deletedAt)
          )
        )
        .limit(1);

      if (existing) {
        return NextResponse.json({
          error: `A contact with email ${v.email} already exists: ${existing.firstName} ${existing.lastName}`,
          duplicate_id: existing.id,
          is_duplicate: true,
        }, { status: 409 });
      }
    }

    // Plan limit check (records a violation + alerts owner; only blocks when USAGE_LIMITS=on)
    const overLimit = await checkLimit(ctx, 'contacts');
    if (overLimit) return overLimit;

    // #3409 — the pre-flight above is a pre-flight: it reads a count and returns
    // before anything is locked, so two concurrent creates both saw "one seat
    // left" and both committed. Here the tenant row is locked FOR UPDATE and the
    // ceiling is re-read under that lock, which is what makes the decision and
    // the write one atomic act — the same rule #3080/#3147 set on the lead doors.
    // The pre-flight stays because it is the half that records the violation and
    // alerts the owner; the two are not interchangeable.
    const enforceLimits = limitsEnforce(ctx);

    // #2597 POST staging: a rule-matched create is held for approval. Dedup and
    // quota admission above have already run, so only the row write is deferred.
    const staged = await stageContactCreateResponse(ctx, v, v);
    if (staged) return staged;

    const admission = await db.transaction(async (tx) => {
      await lockTenantRow(tx, ctx.tenantId);
      if (enforceLimits) {
        const [locked] = await tx
          .select({ currentContacts: tenants.currentContacts, maxContacts: plans.maxContacts })
          .from(tenants)
          .innerJoin(plans, eq(plans.id, tenants.planId))
          .where(eq(tenants.id, ctx.tenantId))
          .limit(1)
          .for('update');

        // The locked snapshot is the tenant's own counter as of this instant, so
        // the +1 is priced against a number no other writer can change until this
        // transaction ends.
        const projected = (locked?.currentContacts ?? 0) + 1;
        if (locked?.maxContacts != null && projected > locked.maxContacts) {
          return { admitted: false as const, limit: locked.maxContacts, actual: projected };
        }
      }

      const [c] = await tx.insert(contacts)
        .values({
          tenantId: ctx.tenantId,
          createdBy: ctx.userId,
          assignedTo: v.assigned_to || ctx.userId,
          firstName: v.first_name,
          lastName: v.last_name ?? '',
          email: v.email?.toLowerCase() ?? null,
          phone: v.phone ?? null,
          jobTitle: v.job_title ?? v.title ?? null,
          companyId: v.company_id || null,
          leadStatus: v.lead_status ?? 'new',
          leadSource: v.lead_source ?? null,
          notes: v.notes?.slice(0, 5000) ?? null,
          tags: v.tags,
          score: v.score,
          city: v.city ?? null,
          country: v.country ?? null,
          website: v.website ?? null,
          linkedinUrl: v.linkedin_url ?? null,
          twitterUrl: v.twitter_url ?? null,
          customFields: v.custom_fields,
        })
        .returning();

      if (!c) throw new Error('Failed to create contact');

      // Activity log — part of the transaction. #1837: do NOT swallow; a
      // failure here must roll back the whole create so we never persist a
      // contact without its audit trail.
      await tx.insert(activities)
        .values({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          contactId: c.id,
          entityType: 'contact',
          entityId: c.id,
          eventType: 'contact_created',
          action: 'create',
          description: `Created contact ${c.firstName} ${c.lastName}`.trim(),
        });

      // Increment contact counter — part of the transaction. #1837: previously
      // swallowed its error (and logged a useless placeholder context), which
      // let the contact commit while the tenant counter silently drifted.
      // Letting it propagate keeps the row count and the counter atomic.
      // #3409: COALESCE-guarded — a NULL counter must not be "incremented" into
      // NULL, which would make the tenant costless to every later ceiling check.
      await tx.update(tenants)
        .set({ currentContacts: sql`COALESCE(${tenants.currentContacts}, 0) + 1` })
        .where(eq(tenants.id, ctx.tenantId));

      return { admitted: true as const, contact: c };
    });

    // The row was never inserted, so the tenant gets the same 402 body the
    // pre-flight would have produced — a client cannot tell which half stopped it.
    if (!admission.admitted) {
      return planLimitReachedResponse('contacts', admission.limit, admission.actual);
    }

    const contact = admission.contact;
    if (!contact) throw new Error('Failed to create contact');

    // #4760: calculated custom fields derive from this row; recompute them after
    // the write (non-fatal: syncCalculatedFields logs its own failures).
    await syncCalculatedFields(ctx.tenantId, 'contact', contact.id, contact);

    // Audit log
    await logAudit({ 
      tenantId: ctx.tenantId, 
      userId: ctx.userId, 
      action:'create', 
      entityType:'contact', 
      entityId: contact.id, 
      newData: { email: v.email, name: `${v.first_name} ${v.last_name}` } 
    });

    // Detached on purpose (#5177): fireWebhooks runs on a FRESH pinned connection (withFreshTenantPin).
    // Awaiting it here held this request's connection while waiting for a second one, so under
    // concurrency every request held one and waited for another and the pool starved (500s; writes
    // that had committed were reported as failures). Delivery itself is the BullMQ `webhooks` worker.
    void fireWebhooks(ctx.tenantId, 'contact.created', { 
      id: contact.id, 
      email: v.email, 
      name: `${v.first_name} ${v.last_name}` 
    }).catch((err) => logError({ error: err, context: 'tenant/contacts POST contact.created webhook', tenantId: ctx.tenantId }));

    // Invalidate dashboard widget caches + the cached list count (#1544 F2) so
    // the new contact reflects in list totals immediately, not after the TTL.
    // Awaited: a dropped invalidation serves stale totals (failures logged,
    // never thrown, so a Redis blip can't 500 the write).
    invalidateWidgetCache(ctx.tenantId, 'stats-contacts', 'contacts-recent', 'activity');
    await invalidateTenantCache(ctx.tenantId).catch((e: unknown) =>
      logError({ error: e as Error, context: 'contacts cache invalidate' })
    );

    // WORKFLOW-C: trigger automation rules (non-blocking)
    const { scheduleAutomations } = await import('@/lib/automation/schedule');
    scheduleAutomations({
      tenantId: ctx.tenantId, 
      userId: ctx.userId,
      event: 'contact.created', 
      data: { ...contact },
    }).catch((err) => logError({ error: err, context: 'tenant/contacts POST evaluateAutomations' }));

    // #2597 A2: project the created contact through the read restrictions.
    const [created] = await enforceFieldRead(ctx, 'contacts', [{ id: contact.id, first_name: contact.firstName, last_name: contact.lastName, email: contact.email, phone: contact.phone, job_title: contact.jobTitle, company_id: contact.companyId, lead_status: contact.leadStatus, lead_source: contact.leadSource, notes: contact.notes, tags: contact.tags, score: contact.score, city: contact.city, country: contact.country, website: contact.website, linkedin_url: contact.linkedinUrl, twitter_url: contact.twitterUrl, custom_fields: contact.customFields, created_at: (contact.createdAt ?? new Date()).toISOString(), updated_at: contact.updatedAt?.toISOString(), user_id: contact.createdBy }]); // #5061: tenant_id intentionally not projected
    return attachStrippedFields(NextResponse.json({ data: created }, { status: 201 }), stripped);
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/contacts POST', requestMethod: 'POST' });
    return apiError(err, "Internal server error", 500);
  }
});
