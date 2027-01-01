/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/v1/deals - List deals
 * POST /api/v1/deals - Create deal
 */

import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/validate';
import { db } from '@/drizzle/db';
import { deals, dealStages, contacts, companies, tenants } from '@/drizzle/schema';
import { eq, and, sql, desc, count } from 'drizzle-orm';
import { requireAuth } from '@/lib/auth/require-auth';
import { requireApiKeyScope } from '@/lib/auth/api-key';
import { requirePerm } from '@/lib/auth/middleware';
import { ownerListScope, resolveRecordActor } from '@/lib/api/record-access';
import { limiters } from '@/lib/rate-limit';
import { handleError, ValidationError } from '@/lib/errors';
import { devLogger } from '@/lib/dev-logger';
import { syncCalculatedFields } from '@/lib/formula/sync';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { checkLimit } from '@/lib/usage/middleware';
import { stripTenantId } from '@/lib/api/strip-tenant-id';
import { parseV1Write, refOrNull } from '@/lib/api/v1-write';
import { v1CreateDealSchema } from '@/lib/api/schemas/v1';
import { attachStrippedFields, enforceFieldRead } from '@/lib/rbac/enforce';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: an `ak_` key must actually carry the deals:read scope.
    const scopeDenied = requireApiKeyScope(ctx, 'deals:read');
    if (scopeDenied) return scopeDenied;
    // finder4 #1: the role and owner rules of GET /api/tenant/deals.
    // Like that route, no `deals.view` gate: everyone lists their own rows.
    const actor = await resolveRecordActor(ctx);
    const scope = await ownerListScope(actor, 'deals', deals);

    const rateCheck = await limiters.deals.check(`deals:${ctx.tenantId}`);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded', code: 'RATE_LIMIT_EXCEEDED' },
        { status: 429, headers: { 'Retry-After': String(rateCheck.reset) } }
      );
    }

    const { searchParams } = new URL(request.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });
    const stageId = searchParams.get('stage_id') || searchParams.get('stage');

    let whereClause = and(
      eq(deals.tenantId, ctx.tenantId),
      sql`${deals.deletedAt} IS NULL`,
      scope,
    );

    if (stageId && stageId.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)) {
      whereClause = and(whereClause, eq(deals.stageId, stageId));
    }

    const results = await db.select({
      id: deals.id,
      title: deals.title,
      value: deals.amount,
      stage_id: deals.stageId,
      stage_name: dealStages.name,
      close_date: deals.closeDate,
      contact_id: deals.contactId,
      company_id: deals.companyId,
      assigned_to: deals.assignedTo,
      created_at: deals.createdAt,
      updated_at: deals.updatedAt,
      first_name: contacts.firstName,
      last_name: contacts.lastName,
      company_name: companies.name,
    })
    .from(deals)
    .leftJoin(dealStages, eq(dealStages.id, deals.stageId))
    .leftJoin(contacts, eq(contacts.id, deals.contactId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .where(whereClause)
    .orderBy(desc(deals.createdAt))
    .limit(limit)
    .offset(offset);

    const [countRes] = await db.select({
      total: count()
    })
    .from(deals)
    .where(and(
      eq(deals.tenantId, ctx.tenantId),
      sql`deleted_at IS NULL`,
      scope,
    ));

    const total = countRes?.total || 0;

    devLogger.request('GET', '/api/v1/deals', 200, 0, undefined, ctx.userId);

    return NextResponse.json({
      data: await enforceFieldRead(actor, 'deals', results),
      pagination: {
        total,
        limit,
        offset,
        hasMore: total > offset + limit,
      },
    });
  } catch (error) {
    devLogger.error(error as Error, 'GET /api/v1/deals');
    return handleError(error);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the deals:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'deals:write');
    if (scopeDenied) return scopeDenied;
    // finder4 #1: the role and owner rules of POST /api/tenant/deals.
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'deals.create');
    if (denied) return denied;

    const rateCheck = await limiters.deals.check(`deals:${ctx.tenantId}`);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded', code: 'RATE_LIMIT_EXCEEDED' },
        { status: 429 }
      );
    }

    // #3409: same ceiling the tenant door consults — see POST /api/v1/leads.
    const overLimit = await checkLimit(ctx, 'deals');
    if (overLimit) return overLimit;

    // H1: Zod plus field-level write permissions, as POST /api/tenant/deals.
    const parsed = await parseV1Write(actor, 'deals', await readJsonBody(request), v1CreateDealSchema);
    if (parsed instanceof NextResponse) return parsed;
    const { data: body, stripped } = parsed;

    // Default stage resolution
    let stageId: string | undefined = body.stage_id || body.stage || undefined;
    if (!stageId || !stageId.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)) {
      // If no valid UUID stage provided, find the first stage of the default pipeline
      const [firstStage] = await db.select({ id: dealStages.id })
        .from(dealStages)
        .orderBy(dealStages.order)
        .limit(1);
      stageId = firstStage?.id;
    }

    if (!stageId) {
      throw new ValidationError('A valid stage_id is required');
    }

    const [result] = await db.transaction(async (tx) => {
      const [created] = await tx.insert(deals).values({
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
        title: body.title,
        amount: String(body.value || body.amount || 0),
        stageId: stageId,
        closeDate: body.close_date ? new Date(body.close_date) : null,
        contactId: refOrNull(body.contact_id),
        companyId: refOrNull(body.company_id),
        assignedTo: body.assigned_to || ctx.userId,
      }).returning();

      if (!created) {
        throw new Error('Failed to create deal');
      }

      // #3409: the row this door creates is what `deals/import` prices its whole
      // batch against (`currentDeals + rows.length > maxDeals`), and the counter
      // is bumped in the same transaction as the insert so a failed bump cannot
      // commit a deal nothing counts. COALESCE because the column is nullable and
      // `NULL + 1` is NULL — a tenant that reached this state would then read as
      // costing nothing to every later ceiling check.
      await tx.update(tenants)
        .set({ currentDeals: sql`COALESCE(${tenants.currentDeals}, 0) + 1` })
        .where(eq(tenants.id, ctx.tenantId));

      return [created];
    });

    // Trigger calculation of formula fields
    await syncCalculatedFields(ctx.tenantId, 'deal', result.id, result);

    devLogger.request('POST', '/api/v1/deals', 201, 0, undefined, ctx.userId);

    // Map back to snake_case for response
    const responseData = {
      ...stripTenantId(result), // #5061: no tenant key in the public API
      contact_id: result.contactId,
      company_id: result.companyId,
      stage_id: result.stageId,
      close_date: result.closeDate,
      assigned_to: result.assignedTo,
      created_at: result.createdAt,
      updated_at: result.updatedAt,
      value: result.amount,
    };

    const [projected] = await enforceFieldRead(actor, 'deals', [responseData]);
    return attachStrippedFields(NextResponse.json({ data: projected }, { status: 201 }), stripped);
  } catch (error) {
    devLogger.error(error as Error, 'POST /api/v1/deals');
    return handleError(error);
  }
});
