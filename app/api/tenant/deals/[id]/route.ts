/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { isLostStageName, isWonStageName } from '@/lib/deals/won-stage';
import { resolveDealStage, stageFailureMessage, normalizeStageField } from '@/lib/deals/resolve-stage';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm, can, type AuthContext } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateDealSchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { deals, contacts, tenants, activities } from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { fireWebhooks } from '@/lib/webhooks';
import { notifyTenantMembers, createNotification } from '@/lib/notifications';
import { logError } from '@/lib/errors-server';
import { cache } from '@/lib/cache';
import { withConcurrencyGuard } from '@/lib/concurrency';
import { updatedAtMs } from '@/lib/api/concurrency';
import { readExpectedUpdatedAt, isSameUpdatedAt, recordConflictResponse, unlessStale } from '@/lib/api/record-conflict';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { enforceFieldRead, enforceFieldWrite, attachStrippedFields } from '@/lib/rbac/enforce';
import { hasRecordGrant } from '@/lib/rbac/record-scope';
import { stageDealPatchResponse } from '@/lib/rbac/approval-producer';
import { scheduleDealLostAutomation } from '@/lib/automation/deal-events';
import { syncCalculatedFields } from '@/lib/formula/sync';
import { apiFail } from '@/lib/api/api-envelope';

export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'deals.view');
    if (deny) return deny;

    const dealId = (await params).id;

    const [row] = await db
      .select({
        id: deals.id,
        title: deals.title,
        stageId: deals.stageId,
        amount: deals.amount,
        closeDate: deals.closeDate,
        contactId: deals.contactId,
        assignedTo: deals.assignedTo,
        createdBy: deals.createdBy,
        metadata: deals.metadata,
        createdAt: deals.createdAt,
        updatedAt: deals.updatedAt,
        deletedAt: deals.deletedAt,
      })
      .from(deals)
      .where(
        and(
          eq(deals.id, dealId),
          eq(deals.tenantId, ctx.tenantId),
          sql`${deals.deletedAt} IS NULL`
        )
      )
      .limit(1);

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // RBAC: if user lacks view_all, allow own records and explicit per-record
    // read grants (#2597 A2).
    if (!can(ctx, 'deals.view_all')) {
      const isOwner = row.assignedTo === ctx.userId || row.createdBy === ctx.userId;
      if (!isOwner && !(await hasRecordGrant(ctx, 'deals', row.id, 'read'))) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }
    }

    // Mapping for legacy compatibility if needed
    const legacyRow = {
      ...row,
      value: row.amount,
      stage: row.stageId, // Original used 'stage' column which is now stageId
    };

    // #2597 A1: project the detail response through the role's read
    // restrictions; hiding `amount` also clears the `value` copy above.
    const [projected] = await enforceFieldRead(ctx, 'deals', [legacyRow]);
    return NextResponse.json({ data: projected });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/deals/[id] GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'deals', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'deals.edit');
    if (deny) return deny;

    const dealId = (await params).id;
    const rawBody = await readJsonBody(req);
    // H3 audit: client's loaded version (legacy keys `_version`/`updated_at` still accepted). Absent = old behaviour.
    const precondition = readExpectedUpdatedAt(rawBody, ['expectedUpdatedAt', '_version', 'updated_at']);
    if (!precondition.ok) return precondition.response;
    const expectedUpdatedAt = precondition.value;
    // #2597 A1: drop keys the role may not write (STRIP, not 403) before they
    // reach the column map. A `value` alias for amount is stripped by the
    // amount restriction too, since normalize + alias both resolve to amount.
    const { body, stripped } = await enforceFieldWrite(ctx, 'deals', rawBody);
    const validated = validateBody(updateDealSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Map legacy 'value' to 'amount' if present. `deals.amount` is a decimal
    // column, so Drizzle expects a string — resolve it separately instead of
    // writing a string back into `v.amount`, which the schema types as a number.
    const rawAmount = v.amount ?? v.value;
    let normalizedAmount: string | undefined;
    if (rawAmount !== undefined) {
      if (!Number.isFinite(rawAmount) || rawAmount < 0 || rawAmount > 999_999_999) {
        return NextResponse.json(apiFail('BAD_REQUEST', 'amount must be between 0 and 999,999,999'), { status: 400 });
      }
      normalizedAmount = rawAmount.toString();
    }

    // Map legacy 'stage' or 'stage_name' (string like "won") to stageId (UUID).
    // Only resolve when the caller actually sent a stage field; a PATCH that
    // doesn't touch the stage must not fail or clear it. The shared resolver
    // validates tenant + pipeline ownership, escapes LIKE metacharacters and
    // reports ambiguity instead of silently picking the wrong stage. (#658)
    let resolvedStageId: string | undefined;
    // Human-readable name of the destination stage, resolved once so the
    // notification/audit show the stage NAME (not a raw UUID) and so the
    // won-stage side-effects can match by name reliably.
    let resolvedStageName: string | null = null;
    const stageProvided = normalizeStageField(v.stage_id) !== undefined
      || normalizeStageField(v.stage) !== undefined
      || normalizeStageField(v.stage_name) !== undefined;
    if (stageProvided) {
      const stageResult = await resolveDealStage(db, {
        stageId: v.stage_id,
        stageName: v.stage ?? v.stage_name,
        pipelineId: v.pipeline_id,
        tenantId: ctx.tenantId,
      });
      if (!stageResult.ok) {
        return NextResponse.json(apiFail('BAD_REQUEST', stageFailureMessage(stageResult)), { status: 400 });
      }
      resolvedStageId = stageResult.stageId;
      resolvedStageName = stageResult.stageName;
    }

    const [prev] = await db
      .select({ stageId: deals.stageId, title: deals.title, contactId: deals.contactId, amount: deals.amount, updatedAt: deals.updatedAt, assignedTo: deals.assignedTo, createdBy: deals.createdBy })
      .from(deals)
      .where(and(eq(deals.id, dealId), eq(deals.tenantId, ctx.tenantId), sql`${deals.deletedAt} IS NULL`))
      .limit(1);

    if (!prev) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // RBAC: if user lacks view_all, allow own records and explicit write grants
    if (!can(ctx, 'deals.view_all')) {
      const isOwner = prev.assignedTo === ctx.userId || prev.createdBy === ctx.userId;
      if (!isOwner && !(await hasRecordGrant(ctx, 'deals', dealId, 'write'))) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }
    }

    // Optimistic concurrency: reject a stale client version early; the UPDATE re-checks it (lockBase).
    if (expectedUpdatedAt && !isSameUpdatedAt(expectedUpdatedAt, prev.updatedAt)) return recordConflictResponse(ctx, 'deals', deals, dealId);
    const lockBase = expectedUpdatedAt ?? prev.updatedAt!;

    // #2597 A3 producer: a rule-matched edit is staged on an approval request
    // and the deal stays untouched until the final step approves it. Without
    // this the approval inbox had no producer at all.
    const staged = await stageDealPatchResponse(ctx, dealId, { ...prev, ...v, amount: normalizedAmount }, v, prev.updatedAt!);
    if (staged) return staged;

    const updateData: Partial<typeof deals.$inferInsert> = { updatedAt: new Date() };

    // Map request fields to columns explicitly. Spreading the validated body
    // would put snake_case keys (`stage_id`, `contact_id`, …) and request-only
    // keys (`value`, `stage`, `stage_name`) into the SET clause, none of which
    // are columns on `deals`.
    if (v.title !== undefined) updateData.title = v.title;
    if (normalizedAmount !== undefined) updateData.amount = normalizedAmount;
    if (v.close_date !== undefined) updateData.closeDate = v.close_date ? new Date(v.close_date) : null;
    if (v.contact_id !== undefined) updateData.contactId = v.contact_id;
    if (v.company_id !== undefined) updateData.companyId = v.company_id;
    if (v.pipeline_id !== undefined) updateData.pipelineId = v.pipeline_id;
    if (v.assigned_to !== undefined) updateData.assignedTo = v.assigned_to;
    // deals has no description column; this dead write would emit invalid SQL
    if (v.metadata !== undefined) updateData.metadata = v.metadata;

    if (resolvedStageId) {
      updateData.stageId = resolvedStageId;
    }

    if (updateData.stageId && prev.stageId !== updateData.stageId) {
      updateData.stageEnteredAt = new Date();
    }

    const written = await unlessStale(expectedUpdatedAt, () => db.transaction(async (tx) => {
      const whereConditions = [eq(deals.id, dealId), eq(deals.tenantId, ctx.tenantId), sql`${deals.deletedAt} IS NULL`];
      const [r] = await withConcurrencyGuard(
        () => tx
          .update(deals)
          .set(updateData)
          .where(and(...whereConditions, updatedAtMs(deals, lockBase)))
          .returning(),
        'Deal',
        lockBase,
      );

      if (updateData.stageId && prev.stageId !== updateData.stageId) {
        await tx.insert(activities).values({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          entityId: dealId,
          entityType: 'deal',
          eventType: 'deal_update',
          description: `Deal stage: ${prev.stageId} → ${updateData.stageId}`,
          metadata: { stage_from: prev.stageId, stage_to: updateData.stageId, action: 'stage_change' },
        });
      }

      return [r];
    }));
    if (!written) return recordConflictResponse(ctx, 'deals', deals, dealId);
    const [row] = written;

    // Reassignment tells the new owner, like create does. Settings offers
    // "Deal assigned to me", but only the create path ever sent it.
    if (row?.assignedTo && row.assignedTo !== prev.assignedTo && row.assignedTo !== ctx.userId) {
      createNotification({
        userId: row.assignedTo,
        tenantId: ctx.tenantId,
        type: 'deal_assigned',
        title: `Deal assigned: ${row.title}`,
        entity_type: 'deal',
        entity_id: dealId,
        link: `/tenant/deals/${dealId}`,
      }).catch((err) => logError({ error: err, context: 'tenant/deals/:id deal_assigned notification' }));
    }

    if (updateData.stageId && prev.stageId !== updateData.stageId) {
      // The resolver always returns the destination stage NAME whenever a stage
      // was supplied (by id or by name), so it is guaranteed set here.
      const stageLabel = resolvedStageName ?? 'a new stage';

      // Logic for stage change
      await notifyTenantMembers({
        tenantId: ctx.tenantId,
        excludeUserId: ctx.userId,
        type: 'deal_stage',
        title: `Deal moved to ${stageLabel}: ${row!.title}`.trim(),
        entity_type: 'deal',
        entity_id: dealId,
        link: `/tenant/deals/${dealId}`
      } as Parameters<typeof notifyTenantMembers>[0]);

      await logAudit({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        action: 'deal_stage_change',
        entityType: 'deal',
        entityId: dealId,
        oldData: { stage: prev.stageId },
        newData: { stage: updateData.stageId, stage_name: resolvedStageName }
      });

      // Fire deal.stage_changed automation + webhooks
      fireWebhooks(ctx.tenantId, 'deal.stage_changed', {
        id: dealId,
        title: row!.title,
        stage_from: prev.stageId,
        stage_to: updateData.stageId,
        stage_name: resolvedStageName,
        contact_id: row!.contactId,
      }).catch((err) => logError({ error: err, context: 'tenant/deals/:id async side-effect' }));

      try {
        const { scheduleAutomations } = await import('@/lib/automation/schedule');
        scheduleAutomations({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          event: 'deal.stage_changed',
          data: { ...row, id: dealId, stage_from: prev.stageId, stage_to: updateData.stageId, stage_name: resolvedStageName },
        }).catch(err => { void logError({ error: err, context: 'tenant/deals/[id] PATCH stage_changed automation' }); });
      } catch (e) {
        await logError({ error: e, context: 'tenant/deals/[id] PATCH automation import' });
      }

      // Fire "won" side-effects when the deal moved into a winning stage.
      // Match common naming conventions ("Won", "Closed Won", "Deal Won",
      // "Closed - Won", …) instead of an exact `=== 'won'` so tenants that
      // rename their winning stage don't silently lose the won email/webhook/
      // automation. (#658)
      if (isWonStageName(resolvedStageName)) {
        await handleDealWon(ctx, dealId, row);
      } else if (isLostStageName(resolvedStageName)) {
        await scheduleDealLostAutomation({ tenantId: ctx.tenantId, userId: ctx.userId, dealId, row: row ?? {} });
      }
    }

    // Awaited: a dropped invalidation serves stale deal data until TTL.
    // Failures are logged (not thrown) so a Redis blip never 500s the write.
    // #4760: recompute calculated custom fields from the updated row.
    if (row) await syncCalculatedFields(ctx.tenantId, 'deal', dealId, row);
    await cache.delByPattern(`tenant:${ctx.tenantId}:deals:*`).catch((e: unknown) =>
      logError({ error: e as Error, context: 'deals cache invalidate' })
    );
    const [projectedRow] = row ? await enforceFieldRead(ctx, 'deals', [row]) : [row];
    return attachStrippedFields(NextResponse.json({ data: projectedRow }), stripped);
  

  } catch (err) {
    await logError({ error: err, context: 'tenant/deals/[id] PATCH', requestMethod: 'PATCH' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'deals', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'deals.delete');
    if (deny) return deny;

    const dealId = (await params).id;

    // RBAC: if user lacks view_all, only allow deleting own records
    if (!can(ctx, 'deals.view_all')) {
      const [existing] = await db
        .select({ assignedTo: deals.assignedTo, createdBy: deals.createdBy })
        .from(deals)
        .where(and(eq(deals.id, dealId), eq(deals.tenantId, ctx.tenantId), sql`${deals.deletedAt} IS NULL`))
        .limit(1);

      if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      const isOwner = existing.assignedTo === ctx.userId || existing.createdBy === ctx.userId;
      if (!isOwner && !(await hasRecordGrant(ctx, 'deals', dealId, 'admin'))) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }
    }

    const [row] = await db.transaction(async (tx) => {
      const [r] = await tx
        .update(deals)
        .set({
          deletedAt: new Date(),
          deletedBy: ctx.userId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(deals.id, dealId),
            eq(deals.tenantId, ctx.tenantId),
            sql`${deals.deletedAt} IS NULL`
          )
        )
        .returning({ id: deals.id });

      if (!r) return [null] as const;

      // Decrement the tenant's currentDeals counter
      await tx.update(tenants)
        .set({ currentDeals: sql`greatest(0, ${tenants.currentDeals} - 1)` })
        .where(eq(tenants.id, ctx.tenantId));

      return [r] as const;
    });

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'delete',
      entityType: 'deal',
      entityId: dealId
    });

    fireWebhooks(ctx.tenantId, 'deal.deleted', { id: dealId }).catch((err) => logError({ error: err, context: 'tenant/deals/:id fireWebhooks deal.deleted' }));

    // Awaited: a dropped invalidation serves stale deal data until TTL.
    // Failures are logged (not thrown) so a Redis blip never 500s the write.
    await cache.delByPattern(`tenant:${ctx.tenantId}:deals:*`).catch((e: unknown) =>
      logError({ error: e as Error, context: 'tenant/deals/:id DELETE cache invalidate' })
    );
    return NextResponse.json({ ok: true, message: 'Moved to trash. Restore within 30 days.' });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/deals/[id] DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});

 
async function handleDealWon(ctx: AuthContext, dealId: string, row: typeof deals.$inferSelect | undefined) {
  if (!row) return;
  // Fire webhooks detached (#5177): awaiting a fresh-pin fan-out while pinned starved the pool.
  void fireWebhooks(ctx.tenantId, 'deal.won', {
    id: dealId,
    title: row.title,
    amount: row.amount,
    contact_id: row.contactId,
  }).catch((err) => logError({ error: err, context: 'tenant/deals/:id async side-effect' }));

  // Send Email
  if (row.contactId) {
    try {
      const [{ sendEmail }, { escapeHtml }] = await Promise.all([import('@/lib/email/service'), import('@/lib/email/escape-html')]);
      const { renderEmailLayout } = await import('@/lib/email/layout');
      const [contactData] = await db
        .select({
          email: contacts.email,
          firstName: contacts.firstName,
          tenantName: tenants.name,
        })
        .from(contacts)
        .innerJoin(tenants, eq(tenants.id, contacts.tenantId))
        .where(
          and(
            eq(contacts.id, row.contactId),
            eq(contacts.tenantId, ctx.tenantId),
            // #3228 — `doNotContact` was the only consent column this read checked, so a contact
            // in the trash still got the deal-won congratulation mail.
            isNull(contacts.deletedAt),
            eq(contacts.doNotContact, false)
          )
        )
        .limit(1);

      if (contactData?.email) {
        // #3045: sendEmail resolves {success:false} on provider rejection —
        // the .catch() could never fire, so deal-won emails failing silently
        // was invisible.
        const emailResult = await sendEmail({
          to: contactData.email, tenantId: ctx.tenantId,
          subject: `Great news from ${contactData.tenantName}!`,
          html: renderEmailLayout({ title: `Great news from ${contactData.tenantName}!`, bodyHtml: `<div>
            <p>Hi ${escapeHtml(String(contactData.firstName || 'there'))},</p>
            <p>We're excited to move forward — your deal <strong>${escapeHtml(String(row!.title))}</strong> has been marked as <strong>Won</strong>!</p>
            <p>Our team will be in touch shortly with next steps.</p>
            <br/>
            <p>Best regards,<br/>${escapeHtml(String(contactData.tenantName))} Team</p>
          </div>` }),
        });
        if (!emailResult.success) {
          await logError({ error: new Error(`Deal-won email rejected: ${emailResult.error ?? 'provider failure'}`), context: 'tenant/deals/[id] deal-won email' });
        }
      }
    } catch (e) {
      await logError({ error: e, context: 'tenant/deals/[id] deal-won email' });
    }
  }

  // Record the win time. `won_at` is now a first-class, indexable column
  // (migration 0084) so reporting/forecasting can query it; we also keep the
  // metadata copy for backward compatibility with any consumer still reading
  // metadata.won_at.
  const wonAt = new Date();
  await db.update(deals)
    .set({
      wonAt,
      metadata: { ...((row.metadata as Record<string, unknown>) || {}), won_at: wonAt.toISOString() }
    })
    // Scope by tenant too — every other write in this route is tenant-scoped;
    // this keeps the won_at write consistent with that invariant so the helper
    // can never touch another tenant's row if reused with an unvalidated id.
    .where(and(eq(deals.id, dealId), eq(deals.tenantId, ctx.tenantId)))
    .catch(err => { void logError({ error: err, context: 'tenant/deals/[id] deal-won won_at update' }); });

  // #1817: optionally create a DRAFT invoice from the won deal (opt-in per
  // tenant via settings.autoInvoiceOnWon, idempotent, non-fatal). This closes
  // the sales→billing gap by populating invoices.dealId for revenue attribution.
  try {
    const { createInvoiceFromWonDeal } = await import('@/lib/billing/deal-invoice');
    await createInvoiceFromWonDeal(
      { tenantId: ctx.tenantId, userId: ctx.userId },
      dealId,
      { title: row.title, amount: row.amount, contactId: row.contactId, companyId: row.companyId },
    );
  } catch (e) {
    await logError({ error: e, context: 'tenant/deals/[id] deal-won invoice create' });
  }

  // Trigger Automations
  try {
    const { scheduleAutomations } = await import('@/lib/automation/schedule');
    scheduleAutomations({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      event: 'deal.won',
      data: { ...row, id: dealId },
    }).catch(err => { void logError({ error: err, context: 'tenant/deals/[id] deal-won automation eval' }); });
  } catch (e) {
    await logError({ error: e, context: 'tenant/deals/[id] deal-won automation import' });
  }
}

