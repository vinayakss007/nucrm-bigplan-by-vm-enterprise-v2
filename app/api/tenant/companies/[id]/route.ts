/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm, can } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateCompanySchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { companies, contacts } from '@/drizzle/schema';
import { eq, and, sql, isNull } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { fireWebhooks } from '@/lib/webhooks';
import { updatedAtMs } from '@/lib/api/concurrency';
import { readExpectedUpdatedAt, isSameUpdatedAt, recordConflictResponse } from '@/lib/api/record-conflict';
import { logError } from '@/lib/errors-server';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { enforceFieldRead, enforceFieldWrite, attachStrippedFields } from '@/lib/rbac/enforce';
import { hasRecordGrant } from '@/lib/rbac/record-scope';
import { stageCompanyPatchResponse, loadBaseUpdatedAt } from '@/lib/rbac/approval-producer';

export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'companies.view');
    if (deny) return deny;

    const id = (await params).id;

    // Subquery for contact count
    const _contactCountQuery = db.select({
      count: sql<number>`count(*)::int`.as('count')
    })
    .from(contacts)
    .where(and(
      eq(contacts.companyId, id),
      isNull(contacts.deletedAt)
    ))
    .as('cc');

    const row = await db.query.companies.findFirst({
      where: and(
        eq(companies.id, id),
        eq(companies.tenantId, ctx.tenantId),
        isNull(companies.deletedAt)
      ),
      extras: {
        contactCount: sql<number>`(SELECT count(*)::int FROM contacts WHERE company_id = companies.id AND deleted_at IS NULL)`.as('contact_count')
      }
    });

    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // RBAC: if user lacks view_all, only allow access to own records
    if (!can(ctx, 'companies.view_all')) {
      const isOwner = row.assignedTo === ctx.userId || row.createdBy === ctx.userId;
      if (!isOwner && !(await hasRecordGrant(ctx, 'companies', id, 'read'))) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      }
    }

    // #2597 A2: project the detail response through the read restrictions.
    const [projected] = await enforceFieldRead(ctx, 'companies', [row]);
    // #5061: enforceFieldRead does not drop the tenant key.
    const { tenantId: _tenantId, ...safeProjected } = projected as typeof projected & { tenantId?: string };
    return NextResponse.json({ data: safeProjected });
 
 
  } catch (err) { 
    await logError({ error: err, context: 'tenant/companies/[id] GET', requestMethod: 'GET' });
    return apiError(err); 
  }
});

export const PATCH = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'companies', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    
    const deny = requirePerm(ctx, 'companies.edit');
    if (deny) return deny;

    const id = (await params).id;

    // RBAC: if user lacks view_all, only allow editing own records
    if (!can(ctx, 'companies.view_all')) {
      const [existing] = await db
        .select({ assignedTo: companies.assignedTo, createdBy: companies.createdBy })
        .from(companies)
        .where(and(eq(companies.id, id), eq(companies.tenantId, ctx.tenantId), isNull(companies.deletedAt)))
        .limit(1);
      const isOwner = existing && (existing.assignedTo === ctx.userId || existing.createdBy === ctx.userId);
      if (!isOwner && !(await hasRecordGrant(ctx, 'companies', id, 'write'))) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      }
    }

    const rawBody = await readJsonBody(req);
    // Optimistic concurrency (H3 audit): the `updated_at` the client loaded.
    // Read the synthetic lock key off the raw body — it is not a DB column, so
    // field-permission stripping never touches it (#2597). Absent = no check.
    const precondition = readExpectedUpdatedAt(rawBody);
    if (!precondition.ok) return precondition.response;
    const expectedUpdatedAt = precondition.value;
    // #2597 A2: drop keys the role may not write (STRIP, not 403) before the column map.
    const { body, stripped } = await enforceFieldWrite(ctx, 'companies', rawBody);
    const validated = validateBody(updateCompanySchema, body);
    if (validated instanceof NextResponse) return validated;

    const v = validated.data;

    // #2597 A3 producer: a rule-matched edit is staged, not applied. Companies
    // PATCH has no preloaded row in the admin branch, so read the CAS base here.
    const base = await loadBaseUpdatedAt('companies', id, ctx.tenantId);
    // A stale token is refused before anything is staged or written.
    if (expectedUpdatedAt && !isSameUpdatedAt(expectedUpdatedAt, base)) {
      return recordConflictResponse(ctx, 'companies', companies, id);
    }
    if (base) {
      const staged = await stageCompanyPatchResponse(ctx, id, { ...v }, v, base);
      if (staged) return staged;
    }

    const updateData: Partial<typeof companies.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (v.name !== undefined) updateData.name = v.name.trim().slice(0, 200);
    if (v.domain !== undefined) updateData.domain = v.domain;
    if (v.industry !== undefined) updateData.industry = v.industry;
    if (v.size !== undefined) updateData.companySize = v.size;
    if (v.annual_revenue !== undefined) updateData.annualRevenue = v.annual_revenue == null ? null : String(v.annual_revenue);
    // The companies UI persists/reads the memo as `notes`; API/SDK callers may
    // send `description`. Keep both columns in sync so the user-visible Notes
    // field (detail page, edit form, list, CSV export) is never silently
    // dropped when only one key is supplied.
    if (v.description !== undefined) {
      updateData.description = v.description;
      if (v.notes === undefined) updateData.notes = v.description;
    }
    if (v.notes !== undefined) {
      updateData.notes = v.notes;
      if (v.description === undefined) updateData.description = v.notes;
    }
    if (v.website !== undefined) updateData.website = v.website;
    if (v.phone !== undefined) updateData.phone = v.phone;
    if (v.billing_address !== undefined) updateData.address = v.billing_address;
    if (v.city !== undefined) updateData.city = v.city;
    if (v.state !== undefined) updateData.state = v.state;
    if (v.country !== undefined) updateData.country = v.country;
    if (v.postal_code !== undefined) updateData.postalCode = v.postal_code;
    if (v.linkedin_url !== undefined) updateData.linkedinUrl = v.linkedin_url;
    if (v.twitter_url !== undefined) updateData.twitterUrl = v.twitter_url;
    if (v.facebook_url !== undefined) updateData.facebookUrl = v.facebook_url;
    if (v.tags !== undefined) updateData.tags = v.tags;
    if (v.custom_fields !== undefined) updateData.customFields = v.custom_fields;

    // The version check is part of the UPDATE itself (#3849, H3 audit), so a
    // write that lands after the check above still makes this one match 0 rows.
    const [row] = await db.update(companies)
      .set(updateData)
      .where(and(
        eq(companies.id, id),
        eq(companies.tenantId, ctx.tenantId),
        isNull(companies.deletedAt),
        ...(expectedUpdatedAt ? [updatedAtMs(companies, expectedUpdatedAt)] : []),
      ))
      .returning();

    if (!row) {
      if (expectedUpdatedAt) return recordConflictResponse(ctx, 'companies', companies, id);
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    await logAudit({ 
      tenantId: ctx.tenantId, 
      userId: ctx.userId, 
      action: 'update', 
      entityType: 'company', 
      entityId: id 
    });

    fireWebhooks(ctx.tenantId, 'company.updated', { id }).catch((err) => logError({ error: err, context: 'tenant/companies/:id fireWebhooks company.updated' }));

    // #2597 A2: project the updated company through the read restrictions.
    const [projected] = await enforceFieldRead(ctx, 'companies', [row]);
    // #5061: enforceFieldRead does not drop the tenant key.
    const { tenantId: _ptid, ...safeProjected } = projected as typeof projected & { tenantId?: string };
    return attachStrippedFields(NextResponse.json({ data: safeProjected }), stripped);
 
 
  } catch (err) { 
    await logError({ error: err, context: 'tenant/companies/[id] PATCH', requestMethod: 'PATCH' });
    return apiError(err); 
  }
});

export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'companies', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'companies.delete');
    if (deny) return deny;

    const id = (await params).id;

    // RBAC: if user lacks view_all, only allow deleting own records
    if (!can(ctx, 'companies.view_all')) {
      const [existing] = await db
        .select({ assignedTo: companies.assignedTo, createdBy: companies.createdBy })
        .from(companies)
        .where(and(eq(companies.id, id), eq(companies.tenantId, ctx.tenantId), isNull(companies.deletedAt)))
        .limit(1);
      const isOwner = existing && (existing.assignedTo === ctx.userId || existing.createdBy === ctx.userId);
      if (!isOwner && !(await hasRecordGrant(ctx, 'companies', id, 'admin'))) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      }
    }

    const [row] = await db.update(companies)
      .set({ 
        deletedAt: new Date(),
        deletedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(and(
        eq(companies.id, id),
        eq(companies.tenantId, ctx.tenantId),
        isNull(companies.deletedAt)
      ))
      .returning({ id: companies.id });

    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    await logAudit({ 
      tenantId: ctx.tenantId, 
      userId: ctx.userId, 
      action: 'delete', 
      entityType: 'company', 
      entityId: id 
    });

    fireWebhooks(ctx.tenantId, 'company.deleted', { id }).catch((err) => logError({ error: err, context: 'tenant/companies/:id fireWebhooks company.deleted' }));

    return NextResponse.json({ ok: true, message: 'Moved to trash. Restore within 30 days.' });
 
 
  } catch (err) { 
    await logError({ error: err, context: 'tenant/companies/[id] DELETE', requestMethod: 'DELETE' });
    return apiError(err); 
  }
});
