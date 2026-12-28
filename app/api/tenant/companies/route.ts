/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, validateQuery, readJsonBody } from '@/lib/api/validate';
import { createCompanySchema, companyQuerySchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { companies, contacts } from '@/drizzle/schema';
import { eq, and, or, sql, ilike, isNull } from 'drizzle-orm';
import { checkRateLimit } from '@/lib/rate-limit';
import { fireWebhooks } from '@/lib/webhooks';
import { logError } from '@/lib/errors-server';
import { escapeLike } from '@/lib/api/sanitize-like';
import { withApiRoute } from '@/lib/api/with-api-route';
import { enforceFieldRead, enforceFieldWrite, attachStrippedFields } from '@/lib/rbac/enforce';
import { getRecordGrantCondition } from '@/lib/rbac/record-scope';
import { stageCompanyCreateResponse } from '@/lib/rbac/approval-producer';
import { ownerScope } from '@/lib/api/owner-scope';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    
    const deny = requirePerm(ctx, 'companies.view');
    if (deny) return deny;

    const { searchParams } = new URL(request.url);
    const query = validateQuery(companyQuerySchema, {
      offset: searchParams.get('offset') ?? undefined,
      limit: searchParams.get('limit') ?? undefined,
      q: searchParams.get('q') ?? undefined,
      industry: searchParams.get('industry') ?? undefined,
    });
    if (query instanceof NextResponse) return query;
    const { offset, limit, q, industry } = query.data;

    const scope = ownerScope(ctx, 'companies.view_all', companies);
    const filters = [
      eq(companies.tenantId, ctx.tenantId),
      isNull(companies.deletedAt)
    ];
    if (scope) {
      const grantScope = await getRecordGrantCondition(ctx, 'companies', companies.id);
      filters.push(grantScope ? or(scope, grantScope)! : scope);
    }

    if (q) {
      filters.push(ilike(companies.name, `%${escapeLike(q)}%`));
    }
    if (industry) {
      filters.push(eq(companies.industry, industry));
    }

    // Subquery for contact counts per company
    const contactCounts = db.select({
      companyId: contacts.companyId,
      count: sql<number>`count(*)::int`.as('contact_count')
    })
    .from(contacts)
    // #2667: the outer `filters` above exclude tombstoned *companies* and this
    // aggregate excluded nothing, so a company's list row counted its deleted
    // contacts while the same company's detail page (`companies/[id]/route.ts`,
    // `contacts/route.ts`, `search/route.ts`, both `data-explorer` routes) did
    // not. Trash three contacts on a ten-contact company and the two screens
    // disagreed, with nothing in the UI to explain which number was right.
    .where(and(eq(contacts.tenantId, ctx.tenantId), isNull(contacts.deletedAt)))
    .groupBy(contacts.companyId)
    .as('cnt');
    
    const [rawData, totalResult] = await Promise.all([
      db.select({
        id: companies.id,
        name: companies.name,
        industry: companies.industry,
        companySize: companies.companySize,
        website: companies.website,
        phone: companies.phone,
        address: companies.address,
        notes: companies.notes,
        customFields: companies.customFields,
        createdAt: companies.createdAt,
        updatedAt: companies.updatedAt,
        contactCount: sql<number>`COALESCE(${contactCounts.count}, 0)`
      })
      .from(companies)
      .leftJoin(contactCounts, eq(contactCounts.companyId, companies.id))
      .where(and(...filters))
      .orderBy(companies.name)
      .limit(limit)
      .offset(offset),

      db.select({ count: sql<number>`COUNT(*)::int` })
        .from(companies)
        .where(and(...filters)),
    ]);

    // Map camelCase to snake_case for frontend compatibility
    // #2597 A2: project the list through the role's read restrictions.
    const data = await enforceFieldRead(ctx, 'companies', rawData.map(c => ({
      id: c.id,
      name: c.name,
      industry: c.industry,
      company_size: c.companySize,
      website: c.website,
      phone: c.phone,
      address: c.address,
      notes: c.notes,
      custom_fields: c.customFields,
      created_at: c.createdAt,
      updated_at: c.updatedAt,
      contact_count: c.contactCount,
    })));

    return NextResponse.json({ data, total: totalResult[0]?.count ?? 0, limit, offset });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/companies GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'companies.create');
    if (deny) return deny;

    const limited = await checkRateLimit(request, { action: 'companies_create', max: 100, windowMinutes: 60 });
    if (limited) return limited;

    const rawBody = await readJsonBody(request);
    // #2597 A2: drop keys the role may not write (STRIP, not 403) before the column map.
    const { body, stripped } = await enforceFieldWrite(ctx, 'companies', rawBody);
    const validated = validateBody(createCompanySchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // #2597 POST staging: a rule-matched create is held for approval.
    const staged = await stageCompanyCreateResponse(ctx, v, v);
    if (staged) return staged;

    const [row] = await db.insert(companies)
      .values({
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
        name: v.name,
        domain: v.domain || null,
        industry: v.industry || null,
        companySize: v.size || null,
        annualRevenue: v.annual_revenue == null ? null : String(v.annual_revenue),
        // The companies UI persists/reads the memo as `notes`; API/SDK callers
        // may send `description`. Mirror the two so both surfaces stay in sync
        // and the user-visible Notes field is never silently dropped.
        description: (v.description ?? v.notes) || null,
        notes: (v.notes ?? v.description) || null,
        website: v.website || null,
        phone: v.phone || null,
        address: v.billing_address || null,
        city: v.city || null,
        state: v.state || null,
        country: v.country || null,
        postalCode: v.postal_code || null,
        linkedinUrl: v.linkedin_url || null,
        twitterUrl: v.twitter_url || null,
        facebookUrl: v.facebook_url || null,
        tags: v.tags,
        customFields: v.custom_fields,
      })
      .returning();

    if (row) {
      fireWebhooks(ctx.tenantId, 'company.created', { id: row.id, name: v.name }).catch((err) => logError({ error: err, context: 'tenant/companies POST fireWebhooks company.created' }));
    }

    // #2597 A2: project the created company through the read restrictions.
    const [created] = row ? await enforceFieldRead(ctx, 'companies', [row]) : [row];
    // #5061: full-row write; the tenant key never leaves the API.
    const { tenantId: _tenantId, ...safeCreated } = (created ?? {}) as Record<string, unknown>;
    return attachStrippedFields(NextResponse.json({ data: safeCreated }, { status: 201 }), stripped);
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/companies POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
