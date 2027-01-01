/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/v1/leads - List leads
 * POST /api/v1/leads - Create lead
 */

import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/validate';
import { db } from '@/drizzle/db';
import { leads, contacts, companies } from '@/drizzle/schema';
import { eq, and, sql, desc, count } from 'drizzle-orm';
import { requireAuth } from '@/lib/auth/require-auth';
import { requireApiKeyScope } from '@/lib/auth/api-key';
import { requirePerm } from '@/lib/auth/middleware';
import { ownerListScope, resolveRecordActor } from '@/lib/api/record-access';
import { limiters } from '@/lib/rate-limit';
import { handleError } from '@/lib/errors';
import { devLogger } from '@/lib/dev-logger';
import { syncCalculatedFields } from '@/lib/formula/sync';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { checkLimit } from '@/lib/usage/middleware';
import { parseV1Write, refOrNull } from '@/lib/api/v1-write';
import { v1CreateLeadSchema } from '@/lib/api/schemas/v1';
import { attachStrippedFields, enforceFieldRead } from '@/lib/rbac/enforce';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: an `ak_` key must actually carry the leads:read scope — before
    // this, no v1 data route consulted the key's scopes at all.
    const scopeDenied = requireApiKeyScope(ctx, 'leads:read');
    if (scopeDenied) return scopeDenied;
    // finder4 #1: the role and owner rules of GET /api/tenant/leads.
    // Like that route, no `leads.view` gate: everyone lists their own rows.
    const actor = await resolveRecordActor(ctx);
    const scope = await ownerListScope(actor, 'leads', leads);

    const rateCheck = await limiters.contacts.check(`leads:${ctx.tenantId}`);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded', code: 'RATE_LIMIT_EXCEEDED' },
        { status: 429, headers: { 'Retry-After': String(rateCheck.reset) } }
      );
    }

    const { searchParams } = new URL(request.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });
    const status = searchParams.get('status') || '';

    const whereClauses = [
      eq(leads.tenantId, ctx.tenantId),
      sql`${leads.deletedAt} IS NULL`
    ];
    if (scope) whereClauses.push(scope);

    if (status) {
      whereClauses.push(eq(leads.leadStatus, status));
    }

    const [results, totalCount] = await Promise.all([
      db.select({
        id: leads.id,
        first_name: leads.firstName,
        last_name: leads.lastName,
        full_name: leads.fullName,
        email: leads.email,
        phone: leads.phone,
        company_name: leads.companyName,
        status: leads.leadStatus,
        source: leads.source,
        score: leads.score,
        created_at: leads.createdAt,
        assigned_to: leads.assignedTo,
        // Joined fields
        contact_first_name: contacts.firstName,
        contact_last_name: contacts.lastName,
        contact_email: contacts.email,
        linked_company_name: companies.name,
      })
      .from(leads)
      .leftJoin(contacts, eq(contacts.id, leads.convertedContactId))
      .leftJoin(companies, eq(companies.id, leads.companyId))
      .where(and(...whereClauses))
      .orderBy(desc(leads.createdAt))
      .limit(limit)
      .offset(offset),

      db.select({ total: count() })
        .from(leads)
        .where(and(eq(leads.tenantId, ctx.tenantId), sql`${leads.deletedAt} IS NULL`, scope))
        .then(rows => rows?.[0]?.total ?? 0)
    ]);

    devLogger.request('GET', '/api/v1/leads', 200, 0, undefined, ctx.userId);

    return NextResponse.json({
      data: await enforceFieldRead(actor, 'leads', results),
      pagination: {
        total: totalCount,
        limit,
        offset,
        hasMore: totalCount > offset + limit,
      },
    });
  } catch (error) {
    devLogger.error(error as Error, 'GET /api/v1/leads');
    return handleError(error);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the leads:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'leads:write');
    if (scopeDenied) return scopeDenied;
    // finder4 #1: the role and owner rules of POST /api/tenant/leads.
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'leads.create');
    if (denied) return denied;

    const rateCheck = await limiters.contacts.check(`leads:${ctx.tenantId}`);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded', code: 'RATE_LIMIT_EXCEEDED' },
        { status: 429 }
      );
    }

    // #3409: this surface writes the same `leads` row as POST /api/tenant/leads,
    // so it has to price it the same way. The tenant door has consulted the plan
    // ceiling since #2432 while this one checked scope and rate limit and then
    // wrote an unbilled row — a tenant at its ceiling could keep creating leads
    // through the API forever. Advisory unless USAGE_LIMITS=on, like every other
    // door, so the violation is recorded either way.
    const overLimit = await checkLimit(ctx, 'leads');
    if (overLimit) return overLimit;

    // H1: Zod plus field-level write permissions, as POST /api/tenant/leads.
    const parsed = await parseV1Write(actor, 'leads', await readJsonBody(request), v1CreateLeadSchema);
    if (parsed instanceof NextResponse) return parsed;
    const { data: body, stripped } = parsed;

    const [result] = await db.insert(leads)
      .values({
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
        firstName: body.first_name,
        lastName: body.last_name,
        email: body.email || null,
        phone: body.phone || null,
        companyName: body.company_name || null,
        companyId: refOrNull(body.company_id),
        convertedContactId: refOrNull(body.contact_id),
        source: body.source || 'manual',
        leadStatus: body.status || 'new',
        score: body.score || 0,
        assignedTo: body.assigned_to || ctx.userId,
        notes: body.notes || null,
      })
      .returning();

    if (!result) {
      throw new Error('Failed to create lead');
    }

    // Trigger calculation of formula fields
    await syncCalculatedFields(ctx.tenantId, 'lead', result.id, result);

    // Map back to snake_case for response
    const responseData = {
      id: result.id,
      first_name: result.firstName,
      last_name: result.lastName,
      email: result.email,
      phone: result.phone,
      company_name: result.companyName,
      status: result.leadStatus,
      source: result.source,
      score: result.score,
      assigned_to: result.assignedTo,
      created_at: result.createdAt,
    };

    devLogger.request('POST', '/api/v1/leads', 201, 0, undefined, ctx.userId);

    const [projected] = await enforceFieldRead(actor, 'leads', [responseData]);
    return attachStrippedFields(NextResponse.json({ data: projected }, { status: 201 }), stripped);
  } catch (error) {
    devLogger.error(error as Error, 'POST /api/v1/leads');
    return handleError(error);
  }
});
