/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/v1/contacts/[id] - Get contact by ID
 * PUT /api/v1/contacts/[id] - Update contact
 * DELETE /api/v1/contacts/[id] - Delete contact
 */

import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/validate';
import { db } from '@/drizzle/db';
import { contacts, contactEmails, companies } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { requireAuth } from '@/lib/auth/require-auth';
import { requireApiKeyScope } from '@/lib/auth/api-key';
import { requirePerm } from '@/lib/auth/middleware';
import { ownedRecordAccessible, resolveRecordActor } from '@/lib/api/record-access';
import { handleError, NotFoundError } from '@/lib/errors';
import { devLogger } from '@/lib/dev-logger';
import { syncCalculatedFields } from '@/lib/formula/sync';
import { cancelOpenEnrollments } from '@/lib/cron/sequence-steps';
import { withApiRoute } from '@/lib/api/with-api-route';
import { updatedAtMs } from '@/lib/api/concurrency';
import { InvalidExpectedUpdatedAtError, withConcurrencyGuard } from '@/lib/concurrency';
import { stripTenantId } from '@/lib/api/strip-tenant-id';
import { parseV1Write, refOrNull } from '@/lib/api/v1-write';
import { v1UpdateContactSchema } from '@/lib/api/schemas/v1';
import { attachStrippedFields, enforceFieldRead } from '@/lib/rbac/enforce';

/**
 * GET /api/v1/contacts/[id]
 */
export const GET = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: an `ak_` key must actually carry the contacts:read scope.
    const scopeDenied = requireApiKeyScope(ctx, 'contacts:read');
    if (scopeDenied) return scopeDenied;
    const { id } = await params;
    // finder4 #1: the role and owner rules of GET /api/tenant/contacts/[id].
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'contacts.view');
    if (denied) return denied;
    if (!(await ownedRecordAccessible(actor, 'contacts', contacts, id, 'read'))) {
      throw new NotFoundError('Contact');
    }

    // Use Drizzle to fetch contact with joined fields
    const [contact] = await db.select({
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
      notes: contacts.notes,
      tags: contacts.tags,
      custom_fields: contacts.customFields,
      created_at: contacts.createdAt,
      updated_at: contacts.updatedAt,
      // Joined fields
      company_name: companies.name,
      primary_email: contactEmails.email,
      primary_phone: contactEmails.phone,
    })
    .from(contacts)
    .leftJoin(contactEmails, and(eq(contactEmails.contactId, contacts.id), eq(contactEmails.isPrimary, true)))
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(and(
      eq(contacts.id, id),
      eq(contacts.tenantId, ctx.tenantId),
      sql`${contacts.deletedAt} IS NULL`
    ))
    .limit(1);

    if (!contact) {
      throw new NotFoundError('Contact');
    }

    devLogger.request('GET', `/api/v1/contacts/${id}`, 200, 0, undefined, ctx.userId);

    const [projected] = await enforceFieldRead(actor, 'contacts', [contact]);
    return NextResponse.json({ data: projected });
  } catch (error) {
    const { id } = await params;
    devLogger.error(error as Error, `GET /api/v1/contacts/${id}`);
    return handleError(error);
  }
});

/**
 * PUT /api/v1/contacts/[id]
 */
export const PUT = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the contacts:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'contacts:write');
    if (scopeDenied) return scopeDenied;
    const { id } = await params;
    // finder4 #1: the role and owner rules of PATCH /api/tenant/contacts/[id].
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'contacts.edit');
    if (denied) return denied;
    if (!(await ownedRecordAccessible(actor, 'contacts', contacts, id, 'write'))) {
      throw new NotFoundError('Contact');
    }
    const rawBody = await readJsonBody(request);
    // H1: Zod plus field-level write permissions, as PATCH /api/tenant/contacts/[id].
    const parsed = await parseV1Write(actor, 'contacts', rawBody, v1UpdateContactSchema);
    if (parsed instanceof NextResponse) return parsed;
    const { data: body, stripped } = parsed;

    // Map allowed fields from snake_case to camelCase
    const updateData: Partial<typeof contacts.$inferInsert> = {};
    if (body.first_name !== undefined) updateData.firstName = body.first_name;
    if (body.last_name !== undefined) updateData.lastName = body.last_name;
    if (body.email !== undefined) updateData.email = body.email;
    if (body.phone !== undefined) updateData.phone = body.phone;
    if (body.company_id !== undefined) updateData.companyId = refOrNull(body.company_id);
    if (body.job_title !== undefined) updateData.jobTitle = body.job_title;
    else if (body.title !== undefined) updateData.jobTitle = body.title;
    if (body.assigned_to !== undefined) updateData.assignedTo = refOrNull(body.assigned_to);
    if (body.lead_status !== undefined) updateData.leadStatus = body.lead_status;
    if (body.lead_source !== undefined) updateData.leadSource = body.lead_source;

    const rawExpectedUpdatedAt = rawBody?.expectedUpdatedAt ?? rawBody?.expected_updated_at;
    if (rawExpectedUpdatedAt !== undefined && rawExpectedUpdatedAt !== null && typeof rawExpectedUpdatedAt !== 'string') {
      throw new InvalidExpectedUpdatedAtError();
    }
    const expectedUpdatedAt = rawExpectedUpdatedAt as string | undefined;

    const conditions = [
      eq(contacts.id, id),
      eq(contacts.tenantId, ctx.tenantId),
    ];
    const runUpdate = () => {
      const updateConditions = [...conditions];
      if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null) {
        updateConditions.push(updatedAtMs(contacts, expectedUpdatedAt));
      }
      return db.update(contacts)
        .set({
          ...updateData,
          updatedAt: new Date(),
          updatedBy: ctx.userId,
        })
        .where(and(...updateConditions))
        .returning();
    };

    const [result] = expectedUpdatedAt === undefined || expectedUpdatedAt === null
      ? await runUpdate()
      : await withConcurrencyGuard(runUpdate, 'Contact', expectedUpdatedAt);

    if (!result) {
      throw new NotFoundError('Contact');
    }

    // Trigger calculation of formula fields
    await syncCalculatedFields(ctx.tenantId, 'contact', id, result);

    devLogger.request('PUT', `/api/v1/contacts/${id}`, 200, 0, undefined, ctx.userId);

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
    return attachStrippedFields(NextResponse.json({ data: projected }), stripped);
  } catch (error) {
    const { id } = await params;
    devLogger.error(error as Error, `PUT /api/v1/contacts/${id}`);
    return handleError(error);
  }
});

/**
 * DELETE /api/v1/contacts/[id]
 * Soft delete
 */
export const DELETE = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #2215: writes through an `ak_` key require the contacts:write scope.
    const scopeDenied = requireApiKeyScope(ctx, 'contacts:write');
    if (scopeDenied) return scopeDenied;
    const { id } = await params;
    // finder4 #1: the role and owner rules of DELETE /api/tenant/contacts/[id].
    const actor = await resolveRecordActor(ctx);
    const denied = requirePerm(actor, 'contacts.delete');
    if (denied) return denied;
    if (!(await ownedRecordAccessible(actor, 'contacts', contacts, id, null))) {
      throw new NotFoundError('Contact');
    }

    // Soft delete - set deleted_at using Drizzle.
    // #2392: the API-key path deleted the contact and left the drip running, so
    // an integration could mail a person it had just removed. One transaction,
    // so "deleted" can never mean "still enrolled".
    const result = await db.transaction(async (tx) => {
      const [r] = await tx.update(contacts)
        .set({
          deletedAt: new Date(),
          deletedBy: ctx.userId,
        })
        .where(and(
          eq(contacts.id, id),
          eq(contacts.tenantId, ctx.tenantId),
          sql`${contacts.deletedAt} IS NULL`
        ))
        .returning({ id: contacts.id });

      if (!r) return null;

      // Wrapped in an object: a delete with zero open enrollments returns 0,
      // and `!0` would read as "contact not found".
      return { cancelledEnrollments: await cancelOpenEnrollments(tx, ctx.tenantId, { contactId: id }) };
    });

    if (!result) {
      throw new NotFoundError('Contact');
    }

    devLogger.request('DELETE', `/api/v1/contacts/${id}`, 200, 0, undefined, ctx.userId);

    return NextResponse.json({ success: true, cancelledEnrollments: result.cancelledEnrollments });
  } catch (error) {
    const { id } = await params;
    devLogger.error(error as Error, `DELETE /api/v1/contacts/${id}`);
    return handleError(error);
  }
});
