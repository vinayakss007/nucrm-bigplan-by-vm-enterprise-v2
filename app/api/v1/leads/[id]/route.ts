/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/v1/leads/[id] - Get lead by ID
 * PUT /api/v1/leads/[id] - Update lead
 * DELETE /api/v1/leads/[id] - Delete lead
 */

import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/validate';
import { db } from '@/drizzle/db';
import { leads } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { requireAuth } from '@/lib/auth/require-auth';
import { requireApiKeyScope } from '@/lib/auth/api-key';
import { requirePerm } from '@/lib/auth/middleware';
import { ownedRecordAccessible, resolveRecordActor } from '@/lib/api/record-access';
import { handleError, NotFoundError, ValidationError } from '@/lib/errors';
import { devLogger } from '@/lib/dev-logger';
import { withApiRoute } from '@/lib/api/with-api-route';
import { updatedAtMs } from '@/lib/api/concurrency';
import { InvalidExpectedUpdatedAtError, withConcurrencyGuard } from '@/lib/concurrency';
import { parseV1Write, refOrNull } from '@/lib/api/v1-write';
import { v1UpdateLeadSchema } from '@/lib/api/schemas/v1';
import { attachStrippedFields, enforceFieldRead } from '@/lib/rbac/enforce';

export const GET = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: an `ak_` key must actually carry the leads:read scope.
    const scopeDenied = requireApiKeyScope(ctx, 'leads:read');
    if (scopeDenied) return scopeDenied;

    const { id } = await params;
    // finder4 #1: the role and owner rules of GET /api/tenant/leads/[id].
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'leads.view');
    if (denied) return denied;
    if (!(await ownedRecordAccessible(actor, 'leads', leads, id, 'read'))) {
      throw new NotFoundError('Lead');
    }

    const [lead] = await db.select({
      id: leads.id,
      first_name: leads.firstName,
      last_name: leads.lastName,
      full_name: leads.fullName,
      email: leads.email,
      phone: leads.phone,
      company_name: leads.companyName,
      source: leads.source,
      status: leads.leadStatus,
      score: leads.score,
      value: leads.value,
      budget: leads.budget,
      assigned_to: leads.assignedTo,
      owner_id: leads.ownerId,
      company_id: leads.companyId,
      title: leads.title,
      website: leads.website,
      mobile: leads.mobile,
      address: leads.address,
      notes: leads.notes,
      created_at: leads.createdAt,
      updated_at: leads.updatedAt,
      metadata: leads.metadata,
    })
    .from(leads)
    .where(and(
      eq(leads.id, id),
      eq(leads.tenantId, ctx.tenantId),
      sql`${leads.deletedAt} IS NULL`
    ))
    .limit(1);

    if (!lead) {
      throw new NotFoundError('Lead not found');
    }

    const [projected] = await enforceFieldRead(actor, 'leads', [lead]);
    return NextResponse.json({ data: projected });
  } catch (error) {
    devLogger.error(error as Error, 'GET /api/v1/leads/[id]');
    return handleError(error);
  }
});

export const PUT = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the leads:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'leads:write');
    if (scopeDenied) return scopeDenied;

    const { id } = await params;
    // finder4 #1: the role and owner rules of PATCH /api/tenant/leads/[id].
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'leads.edit');
    if (denied) return denied;
    if (!(await ownedRecordAccessible(actor, 'leads', leads, id, 'write'))) {
      throw new NotFoundError('Lead');
    }
    const rawBody = await readJsonBody(request);
    // H1: Zod plus field-level write permissions, as PATCH /api/tenant/leads/[id].
    const parsed = await parseV1Write(actor, 'leads', rawBody, v1UpdateLeadSchema);
    if (parsed instanceof NextResponse) return parsed;
    const { data: body, stripped } = parsed;
    const updateFields: Partial<typeof leads.$inferInsert> = {};

    if (body.first_name !== undefined) updateFields.firstName = body.first_name;
    if (body.last_name !== undefined) updateFields.lastName = body.last_name;
    if (body.email !== undefined) updateFields.email = body.email;
    if (body.phone !== undefined) updateFields.phone = body.phone;
    if (body.company_name !== undefined) updateFields.companyName = body.company_name;
    if (body.status !== undefined) updateFields.leadStatus = body.status;
    if (body.source !== undefined) updateFields.source = body.source;
    if (body.score !== undefined) updateFields.score = body.score;
    if (body.assigned_to !== undefined) updateFields.assignedTo = refOrNull(body.assigned_to);
    if (body.notes !== undefined) updateFields.notes = body.notes;

    if (Object.keys(updateFields).length === 0) {
      throw new ValidationError('No valid fields to update');
    }

    const rawExpectedUpdatedAt = rawBody?.expectedUpdatedAt ?? rawBody?.expected_updated_at;
    if (rawExpectedUpdatedAt !== undefined && rawExpectedUpdatedAt !== null && typeof rawExpectedUpdatedAt !== 'string') {
      throw new InvalidExpectedUpdatedAtError();
    }
    const expectedUpdatedAt = rawExpectedUpdatedAt as string | undefined;

    const conditions = [
      eq(leads.id, id),
      eq(leads.tenantId, ctx.tenantId),
      sql`${leads.deletedAt} IS NULL`,
    ];
    const runUpdate = () => {
      const updateConditions = [...conditions];
      if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null) {
        updateConditions.push(updatedAtMs(leads, expectedUpdatedAt));
      }
      return db.update(leads)
        .set({
          ...updateFields,
          updatedAt: new Date(),
          updatedBy: ctx.userId,
        })
        .where(and(...updateConditions))
        .returning();
    };

    const [result] = expectedUpdatedAt === undefined || expectedUpdatedAt === null
      ? await runUpdate()
      : await withConcurrencyGuard(runUpdate, 'Lead', expectedUpdatedAt);

    if (!result) {
      throw new NotFoundError('Lead not found');
    }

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
      notes: result.notes,
      updated_at: result.updatedAt,
    };

    devLogger.request('PUT', '/api/v1/leads/[id]', 200, 0, undefined, ctx.userId);

    const [projected] = await enforceFieldRead(actor, 'leads', [responseData]);
    return attachStrippedFields(NextResponse.json({ data: projected }), stripped);
  } catch (error) {
    devLogger.error(error as Error, 'PUT /api/v1/leads/[id]');
    return handleError(error);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the leads:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'leads:write');
    if (scopeDenied) return scopeDenied;

    const { id } = await params;
    // finder4 #1: the role and owner rules of DELETE /api/tenant/leads/[id].
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'leads.delete');
    if (denied) return denied;
    if (!(await ownedRecordAccessible(actor, 'leads', leads, id, null))) {
      throw new NotFoundError('Lead');
    }

    const [deleted] = await db.update(leads)
      .set({ 
        deletedAt: new Date(),
        deletedBy: ctx.userId
      })
      .where(and(
        eq(leads.id, id),
        eq(leads.tenantId, ctx.tenantId),
        sql`${leads.deletedAt} IS NULL`
      ))
      .returning({ id: leads.id });

    if (!deleted) {
      throw new NotFoundError('Lead not found');
    }

    devLogger.request('DELETE', '/api/v1/leads/[id]', 200, 0, undefined, ctx.userId);

    return NextResponse.json({ ok: true, message: 'Lead deleted' });
  } catch (error) {
    devLogger.error(error as Error, 'DELETE /api/v1/leads/[id]');
    return handleError(error);
  }
});
