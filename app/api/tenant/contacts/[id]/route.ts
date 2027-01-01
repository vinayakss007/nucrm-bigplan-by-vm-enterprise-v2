/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateContactSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm, can } from '@/lib/auth/middleware';
import { withApiRoute } from '@/lib/api/with-api-route';
import { db } from '@/drizzle/db';
import { contacts, companies, users, activities, tenants } from '@/drizzle/schema';
import { eq, and, sql, ne } from 'drizzle-orm';
import { cancelOpenEnrollments } from '@/lib/cron/sequence-steps';
import { logAudit } from '@/lib/audit';
import { trackFieldChange } from '@/lib/history';
import { fireWebhooks } from '@/lib/webhooks';
import { logError } from '@/lib/errors-server';
import { invalidateWidgetCache } from '@/lib/dashboard/widget-cache';
import { withConcurrencyGuard, ConcurrencyError } from '@/lib/concurrency';
import { isEntityId } from '@/lib/id';
import { updatedAtMs } from '@/lib/api/concurrency';
import { readExpectedUpdatedAt, isSameUpdatedAt, recordConflictResponse } from '@/lib/api/record-conflict';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { enforceFieldRead, enforceFieldWrite, attachStrippedFields } from '@/lib/rbac/enforce';
import { hasRecordGrant } from '@/lib/rbac/record-scope';
import { stageContactPatchResponse } from '@/lib/rbac/approval-producer';
import { changedFieldKeys } from '@/lib/automation/changed-fields';
import { syncCalculatedFields } from '@/lib/formula/sync';
import { apiFail } from '@/lib/api/api-envelope';

// #1615: withApiRoute pins ONE connection for the whole handler body (auth +
// all db queries share it) so RLS is enforced on the pinned connection. The
// route-context (params) is passed through unchanged. No-op under PgBouncer.
export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    
    const deny = requirePerm(ctx, 'contacts.view');
    if (deny) return deny;
    
    const contactId = (await params).id;
    if (!isEntityId(contactId)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    const [row] = await db
      .select({
        // Select all fields from contact
        id: contacts.id,
        tenantId: contacts.tenantId,
        companyId: contacts.companyId,
        assignedTo: contacts.assignedTo,
        createdBy: contacts.createdBy,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
        phone: contacts.phone,
        jobTitle: contacts.jobTitle,
        leadStatus: contacts.leadStatus,
        lifecycleStage: contacts.lifecycleStage,
        score: contacts.score,
        notes: contacts.notes,
        tags: contacts.tags,
        customFields: contacts.customFields,
        metadata: contacts.metadata,
        createdAt: contacts.createdAt,
        updatedAt: contacts.updatedAt,
        deletedAt: contacts.deletedAt,
        // Joined fields
        companyName: companies.name,
        assignedName: users.fullName,
      })
      .from(contacts)
      .leftJoin(companies, eq(companies.id, contacts.companyId))
      .leftJoin(users, eq(users.id, contacts.assignedTo))
      .where(
        and(
          eq(contacts.id, contactId),
          eq(contacts.tenantId, ctx.tenantId),
          sql`${contacts.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // RBAC: if user lacks view_all, only allow access to own records
    if (!can(ctx, 'contacts.view_all')) {
      const isOwner = row.assignedTo === ctx.userId || row.createdBy === ctx.userId;
      if (!isOwner && !(await hasRecordGrant(ctx, 'contacts', row.id, 'read'))) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }
    }

    // Map fields to match legacy expectations if necessary (e.g., snake_case in JSON response)
    // The select object already uses camelCase keys which Next.js will preserve.
    // If the frontend expects snake_case, we might need to map them back.
    // However, the original SELECT c.* would return snake_case from DB.
    // Drizzle select with object keys will return those keys.

    // #2597 A2: project the response through the role's read restrictions.
    const [projected] = row ? await enforceFieldRead(ctx, 'contacts', [row]) : [row];
    // #5061: full-row read; the tenant key never leaves the API.
    const { tenantId: _tenantId, ...safeProjected } = (projected ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeProjected });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/contacts/[id] GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'contacts', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contacts.edit');
    if (deny) return deny;

    const contactId = (await params).id;
    if (!isEntityId(contactId)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    const rawBody = await readJsonBody(req);
    // H3 audit: the `updated_at` the client loaded. Read off the raw body (it is
    // not a column, so field stripping never touches it). Absent = old behaviour.
    const precondition = readExpectedUpdatedAt(rawBody);
    if (!precondition.ok) return precondition.response;
    const expectedUpdatedAt = precondition.value;
    // #2597 A2: drop keys the role may not write (STRIP, not 403) before the
    // column map; a multi-key PATCH still applies the permitted keys.
    const { body, stripped } = await enforceFieldWrite(ctx, 'contacts', rawBody);

    const validated = validateBody(updateContactSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const email = v.email?.trim();
    if (email) {
      const [dup] = await db
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            eq(contacts.tenantId, ctx.tenantId),
            eq(sql`lower(${contacts.email})`, email.toLowerCase()),
            ne(contacts.id, contactId),
            sql`${contacts.deletedAt} IS NULL`
          )
        )
        .limit(1);

      if (dup) {
        return NextResponse.json(
          { error: 'Another contact with this email already exists', is_duplicate: true, duplicate_id: dup.id },
          { status: 409 }
        );
      }
    }

    // Map snake_case to camelCase for Drizzle
 
 
    const updateData: Partial<typeof contacts.$inferInsert> = {};
    if (v.first_name !== undefined) updateData.firstName = v.first_name;
    if (v.last_name !== undefined) updateData.lastName = v.last_name;
    if (v.email !== undefined) updateData.email = v.email;
    if (v.phone !== undefined) updateData.phone = v.phone;
    if (v.job_title !== undefined) updateData.jobTitle = v.job_title;
    else if (v.title !== undefined) updateData.jobTitle = v.title;
    if (v.company_id !== undefined) updateData.companyId = v.company_id;
    if (v.assigned_to !== undefined) updateData.assignedTo = v.assigned_to;
    if (v.lead_status !== undefined) updateData.leadStatus = v.lead_status;
    if (v.lead_source !== undefined) updateData.leadSource = v.lead_source;
    if (v.notes !== undefined) updateData.notes = v.notes;
    if (v.tags !== undefined) updateData.tags = v.tags;
    if (v.score !== undefined) updateData.score = v.score;
    if (v.city !== undefined) updateData.city = v.city;
    if (v.country !== undefined) updateData.country = v.country;
    if (v.website !== undefined) updateData.website = v.website;
    if (v.linkedin_url !== undefined) updateData.linkedinUrl = v.linkedin_url;
    if (v.twitter_url !== undefined) updateData.twitterUrl = v.twitter_url;
    if (v.custom_fields !== undefined) updateData.customFields = v.custom_fields;

    const [existing] = await db
      .select({
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
        phone: contacts.phone,
        jobTitle: contacts.jobTitle,
        leadStatus: contacts.leadStatus,
        lifecycleStage: contacts.lifecycleStage,
        notes: contacts.notes,
        leadSource: contacts.leadSource,
        tags: contacts.tags,
        score: contacts.score,
        city: contacts.city,
        country: contacts.country,
        website: contacts.website,
        linkedinUrl: contacts.linkedinUrl,
        twitterUrl: contacts.twitterUrl,
        customFields: contacts.customFields,
        companyId: contacts.companyId,
        assignedTo: contacts.assignedTo,
        createdBy: contacts.createdBy,
        updatedAt: contacts.updatedAt,
      })
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, ctx.tenantId), sql`${contacts.deletedAt} IS NULL`))
      .limit(1);

    if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // RBAC: if user lacks view_all, only allow editing own records
    if (!can(ctx, 'contacts.view_all')) {
      const isOwner = existing.assignedTo === ctx.userId || existing.createdBy === ctx.userId;
      if (!isOwner && !(await hasRecordGrant(ctx, 'contacts', contactId, 'write'))) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }
    }

    // H3 audit: a stale token is refused before anything is staged or written.
    if (expectedUpdatedAt && !isSameUpdatedAt(expectedUpdatedAt, existing.updatedAt)) {
      return recordConflictResponse(ctx, 'contacts', contacts, contactId);
    }
    // The UPDATE compares against the client's version when it sent one, so a
    // write that lands between the read above and the UPDATE still loses.
    const lockBase = expectedUpdatedAt ?? existing.updatedAt!;

    // #2597 A3 producer: a rule-matched edit is staged, not applied.
    const staged = await stageContactPatchResponse(
      ctx, contactId, { ...existing, ...v }, v, existing.updatedAt!,
    );
    if (staged) return staged;

    let row: typeof contacts.$inferSelect | undefined;
    try {
      [row] = await db.transaction(async (tx) => {
        const [r] = await withConcurrencyGuard(
          () => tx
            .update(contacts)
            .set({
              ...updateData,
              updatedAt: new Date(),
            })
            .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, ctx.tenantId), updatedAtMs(contacts, lockBase), sql`${contacts.deletedAt} IS NULL`))
            .returning(),
          'Contact',
          lockBase,
        );

        // Activity log
        await tx.insert(activities).values({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          contactId: contactId,
          entityId: contactId,
          entityType: 'contact',
          eventType: 'note',
          description: `Updated contact ${r?.firstName} ${r?.lastName || ''}`.trim(),
          action: 'update',
        });

        return [r];
      });
    } catch (err) {
      if (expectedUpdatedAt && err instanceof ConcurrencyError) {
        return recordConflictResponse(ctx, 'contacts', contacts, contactId);
      }
      throw err;
    }

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // #4760: recompute calculated custom fields from the updated row.
    await syncCalculatedFields(ctx.tenantId, 'contact', contactId, row);

    const ipAddress = req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || undefined;
    const userAgent = req.headers.get('user-agent') || undefined;

    const fieldsToTrack: Record<string, string> = {
      firstName: 'First Name',
      lastName: 'Last Name',
      email: 'Email',
      phone: 'Phone',
      jobTitle: 'Job Title',
      leadStatus: 'Lead Status',
      lifecycleStage: 'Lifecycle Stage',
      notes: 'Notes',
      companyId: 'Company',
      assignedTo: 'Assigned To',
    };

    for (const [field, label] of Object.entries(fieldsToTrack)) {
      if (updateData[field as keyof typeof updateData] !== undefined) {
        await trackFieldChange(
          ctx.tenantId,
          ctx.userId,
          (ctx as { user?: { fullName?: string | null } }).user?.fullName ?? null,
          ctx.user?.email || null,
          'contact',
          contactId,
          field,
          label,
          existing[field as keyof typeof existing],
          updateData[field as keyof typeof updateData],
          ipAddress,
          userAgent
        );
      }
    }

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'update',
      entityType: 'contact',
      entityId: contactId
    });

    fireWebhooks(ctx.tenantId, 'contact.updated', { id: contactId }).catch((err) => logError({ error: err, context: 'tenant/contacts/:id fireWebhooks contact.updated' }));

    // #4753: `contact.updated` is offered in the automation builder, so the
    // event must actually be dispatched. changedFields lets a condition test
    // what moved; an empty patch dispatches nothing.
    const changedFields = changedFieldKeys(existing, updateData as Record<string, unknown>);
    if (changedFields.length > 0) {
      try {
        const { scheduleAutomations } = await import('@/lib/automation/schedule');
        scheduleAutomations({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          event: 'contact.updated',
          contactId,
          data: { ...row, changedFields },
        }).catch((err) => { void logError({ error: err, context: 'tenant/contacts/[id] contact.updated automation' }); });
      } catch (e) {
        await logError({ error: e, context: 'tenant/contacts/[id] automation import' });
      }
    }

    invalidateWidgetCache(ctx.tenantId, 'stats-contacts', 'contacts-recent', 'activity');

    // #2597 A2: project the response through the role's read restrictions.
    const [projected] = row ? await enforceFieldRead(ctx, 'contacts', [row]) : [row];
    // #5061: full-row write; the tenant key never leaves the API.
    const { tenantId: _ptid, ...safeProjected } = (projected ?? {}) as Record<string, unknown>;
    return attachStrippedFields(NextResponse.json({ data: safeProjected }), stripped);
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/contacts/[id] PATCH', requestMethod: 'PATCH' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'contacts', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contacts.delete');
    if (deny) return deny;

    const contactId = (await params).id;
    if (!isEntityId(contactId)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // RBAC: if user lacks view_all, only allow deleting own records
    if (!can(ctx, 'contacts.view_all')) {
      const [existing] = await db
        .select({ assignedTo: contacts.assignedTo, createdBy: contacts.createdBy })
        .from(contacts)
        .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, ctx.tenantId), sql`${contacts.deletedAt} IS NULL`))
        .limit(1);

      if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      if (existing.assignedTo !== ctx.userId && existing.createdBy !== ctx.userId) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }
    }

    // SOFT DELETE
    const deleted = await db.transaction(async (tx) => {
      const [r] = await tx
        .update(contacts)
        .set({
          deletedAt: new Date(),
          deletedBy: ctx.userId,
          isArchived: true,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(contacts.id, contactId),
            eq(contacts.tenantId, ctx.tenantId),
            sql`${contacts.deletedAt} IS NULL`
          )
        )
        .returning({ id: contacts.id });

      if (!r) return null;

      await tx.update(tenants)
        .set({ currentContacts: sql`greatest(0, ${tenants.currentContacts} - 1)` })
        .where(eq(tenants.id, ctx.tenantId));

      // #2392: trashing a contact has to stop its drip in the same
      // transaction. Cancelling (rather than leaving rows 'active' for the
      // cron to skip) is also what keeps a restore from silently resuming
      // outbound email to a person the tenant removed.
      const cancelledEnrollments = await cancelOpenEnrollments(tx, ctx.tenantId, { contactId });

      return { cancelledEnrollments };
    });

    if (!deleted) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'delete',
      entityType: 'contact',
      entityId: contactId
    });

    fireWebhooks(ctx.tenantId, 'contact.deleted', { id: contactId }).catch((err) => logError({ error: err, context: 'tenant/contacts/:id fireWebhooks contact.deleted' }));

    invalidateWidgetCache(ctx.tenantId, 'stats-contacts', 'contacts-recent', 'activity');

    return NextResponse.json({
      ok: true,
      cancelledEnrollments: deleted.cancelledEnrollments,
      message: 'Moved to trash. Restore within 30 days.',
    });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/contacts/[id] DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});

