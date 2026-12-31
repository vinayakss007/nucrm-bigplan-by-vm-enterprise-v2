/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/v1/contacts - List contacts
 * POST /api/v1/contacts - Create contact
 */

import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/validate';
import { escapeLike } from '@/lib/api/sanitize-like';
import { db } from '@/drizzle/db';
import { contacts, companies, tenants, plans } from '@/drizzle/schema';
import { eq, and, or, ilike, sql, desc, count } from 'drizzle-orm';
import { requireAuth } from '@/lib/auth/require-auth';
import { requireApiKeyScope } from '@/lib/auth/api-key';
import { requirePerm } from '@/lib/auth/middleware';
import { ownerListScope, resolveRecordActor } from '@/lib/api/record-access';
import { limiters } from '@/lib/rate-limit';
import { handleError } from '@/lib/errors';
import { devLogger } from '@/lib/dev-logger';
import { syncCalculatedFields } from '@/lib/formula/sync';
import { SUNSET_DATE, MIGRATION_GUIDE_URL } from '@/lib/api/deprecation';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { lockTenantRow } from '@/lib/db/tenant-lock';
import { stripTenantId } from '@/lib/api/strip-tenant-id';
import { parseV1Write, refOrNull } from '@/lib/api/v1-write';
import { v1CreateContactSchema } from '@/lib/api/schemas/v1';
import { attachStrippedFields, enforceFieldRead } from '@/lib/rbac/enforce';
import { checkLimit, limitsEnforce, planLimitReachedResponse } from '@/lib/usage/middleware';

function addDeprecationHeaders(response: NextResponse) {
  response.headers.set('Deprecation', 'true');
  response.headers.set('Sunset', SUNSET_DATE);
  response.headers.set('Link', `<${MIGRATION_GUIDE_URL}>; rel="deprecation"; title="Migration Guide"`);
  response.headers.set('X-API-Version', 'v1-deprecated');
  response.headers.set('X-API-V2-Path', '/api/tenant/contacts');
  return response;
}

/**
 * GET /api/v1/contacts
 * List all contacts for current tenant
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    // Authenticate and get tenant context
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: an `ak_` key must actually carry the contacts:read scope.
    const scopeDenied = requireApiKeyScope(ctx, 'contacts:read');
    if (scopeDenied) return scopeDenied;
    // finder4 #1: the role and owner rules of GET /api/tenant/contacts.
    // Like that route, no `contacts.view` gate: everyone lists their own rows.
    const actor = await resolveRecordActor(ctx);
    const scope = await ownerListScope(actor, 'contacts', contacts);
    
    // Rate limiting
    const rateCheck = await limiters.contacts.check(`contacts:${ctx.tenantId}`);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded', code: 'RATE_LIMIT_EXCEEDED' },
        { status: 429, headers: { 'Retry-After': String(rateCheck.reset) } }
      );
    }

    // Parse query params
    const { searchParams } = new URL(request.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });
    const search = searchParams.get('search') || '';

    // Build where clause
    let whereClause = and(
      eq(contacts.tenantId, ctx.tenantId),
      sql`${contacts.deletedAt} IS NULL`,
      scope,
    );

    if (search) {
      whereClause = and(whereClause, or(
        ilike(contacts.firstName, `%${escapeLike(search)}%`),
        ilike(contacts.lastName, `%${escapeLike(search)}%`),
        ilike(contacts.email, `%${escapeLike(search)}%`)
      ));
    }

    // Execute query with explicit snake_case aliases for backward compatibility
    const results = await db.select({
      id: contacts.id,
      company_id: contacts.companyId,
      first_name: contacts.firstName,
      last_name: contacts.lastName,
      email: contacts.email,
      phone: contacts.phone,
      title: contacts.jobTitle,
      lead_source: contacts.leadSource,
      lead_status: contacts.leadStatus,
      lifecycle_stage: contacts.lifecycleStage,
      score: contacts.score,
      company_name: companies.name,
      created_at: contacts.createdAt,
      updated_at: contacts.updatedAt,
      last_contacted_at: contacts.lastContactedAt,
    })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(whereClause)
    .orderBy(desc(contacts.createdAt))
    .limit(limit)
    .offset(offset);

    // Get total count
    const [countResult] = await db.select({
      total: count()
    })
    .from(contacts)
    .where(and(
      eq(contacts.tenantId, ctx.tenantId),
      sql`deleted_at IS NULL`,
      scope,
    ));

    const total = countResult?.total || 0;

    devLogger.request('GET', '/api/v1/contacts', 200, 0, undefined, ctx.userId);

    const response = NextResponse.json({
      data: await enforceFieldRead(actor, 'contacts', results),
      pagination: {
        total,
        limit,
        offset,
        hasMore: total > offset + limit,
      },
    });
    return addDeprecationHeaders(response);
  } catch (error) {
    devLogger.error(error as Error, 'GET /api/v1/contacts');
    return handleError(error);
  }
});

/**
 * POST /api/v1/contacts
 * Create a new contact
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the contacts:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'contacts:write');
    if (scopeDenied) return scopeDenied;
    // finder4 #1: same role check as POST /api/tenant/contacts.
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'contacts.create');
    if (denied) return denied;
    
    // Rate limiting
    const rateCheck = await limiters.contacts.check(`contacts:${ctx.tenantId}`);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded', code: 'RATE_LIMIT_EXCEEDED' },
        { status: 429 }
      );
    }

    // H1: Zod plus field-level write permissions, as POST /api/tenant/contacts.
    const parsed = await parseV1Write(actor, 'contacts', await readJsonBody(request), v1CreateContactSchema);
    if (parsed instanceof NextResponse) return parsed;
    const { data: body, stripped } = parsed;

    // finder3 #9: this door never read maxContacts, so an API key could create
    // contacts past the plan limit. Same two halves as POST /api/tenant/contacts:
    // the pre-flight records the violation and alerts the owner, and the ceiling
    // is re-read under the tenant row lock so two concurrent creates can't both
    // take the last slot.
    const overLimit = await checkLimit(ctx, 'contacts');
    if (overLimit) return overLimit;
    const enforceLimits = limitsEnforce(ctx);

    // Insert contact using Drizzle.
    //
    // #3409: this public door admitted the row and left `currentContacts` where
    // it was, so every plan gate the tenant later hits was priced against a
    // count that had already fallen behind reality. The bump is now in the same
    // transaction as the insert (#1837's rule on the tenant door): if the bump
    // fails, the contact does not commit.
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
        const projected = (locked?.currentContacts ?? 0) + 1;
        if (locked?.maxContacts != null && projected > locked.maxContacts) {
          return { admitted: false as const, limit: locked.maxContacts, actual: projected };
        }
      }
      const [created] = await tx.insert(contacts).values({
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
        firstName: body.first_name,
        lastName: body.last_name,
        email: body.email,
        phone: body.phone,
        companyId: refOrNull(body.company_id),
        jobTitle: body.title || body.job_title,
        assignedTo: body.assigned_to || ctx.userId,
        originalOwnerId: body.assigned_to || ctx.userId,
        leadSource: body.lead_source || 'manual',
        leadStatus: body.lead_status || 'new',
      }).returning();

      if (!created) throw new Error('Failed to create contact');

      await tx
        .update(tenants)
        .set({ currentContacts: sql`COALESCE(${tenants.currentContacts}, 0) + 1` })
        .where(eq(tenants.id, ctx.tenantId));

      return { admitted: true as const, contact: created };
    });
    if (!admission.admitted) {
      return planLimitReachedResponse('contacts', admission.limit, admission.actual);
    }
    const result = admission.contact;

    // Trigger calculation of formula fields
    await syncCalculatedFields(ctx.tenantId, 'contact', result.id, result);

    devLogger.request('POST', '/api/v1/contacts', 201, 0, undefined, ctx.userId);

    // Map result back to snake_case for response
    const responseData = {
      ...stripTenantId(result), // #5061: no tenant key in the public API
      company_id: result.companyId,
      first_name: result.firstName,
      last_name: result.lastName,
      job_title: result.jobTitle,
      lead_source: result.leadSource,
      lead_status: result.leadStatus,
      created_at: result.createdAt,
      updated_at: result.updatedAt,
    };

    const [projected] = await enforceFieldRead(actor, 'contacts', [responseData]);
    const response = NextResponse.json({ data: projected }, { status: 201 });
    return addDeprecationHeaders(attachStrippedFields(response, stripped));
  } catch (error) {
    devLogger.error(error as Error, 'POST /api/v1/contacts');
    return handleError(error);
  }
});
