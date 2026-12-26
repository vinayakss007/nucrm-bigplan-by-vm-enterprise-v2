/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateFollowUpSchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { followUps } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantId } from '@/lib/api/strip-tenant-id';

 
 
export const PATCH = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'followUps', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tasks.edit');
    if (deny) return deny;

    const id = (await params).id;
    const body = await readJsonBody(req);
    const validated = validateBody(updateFollowUpSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, followUps, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    // #3407: when the payload writes status, claim the exact status that is
    // live now. concurrencyGuard only compares when the client supplied a
    // token; without one a concurrent complete/reopen could be overwritten,
    // leaving completedAt/missedDays inconsistent with the new status.
    let fromStatus: string | undefined;
    if (v.status !== undefined) {
      const [current] = await db
        .select({ status: followUps.status })
        .from(followUps)
        .where(and(
          eq(followUps.id, id),
          eq(followUps.tenantId, ctx.tenantId),
          isNull(followUps.deletedAt),
        ))
        .limit(1);
      if (!current) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      fromStatus = current.status;
    }

    const updateData: Partial<typeof followUps.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (v.title !== undefined) updateData.title = v.title;
    if (v.description !== undefined) updateData.description = v.description;
    // due_date is NOT NULL — a null clear would violate the column constraint
    if (v.due_date) updateData.dueDate = new Date(v.due_date);
    if (v.status !== undefined) updateData.status = v.status;
    if (v.lead_id !== undefined) updateData.leadId = v.lead_id;
    if (v.contact_id !== undefined) updateData.contactId = v.contact_id;
    if (v.deal_id !== undefined) updateData.dealId = v.deal_id;
    if (v.assigned_to !== undefined) updateData.assignedTo = v.assigned_to;
    if (v.auto_ai_enabled !== undefined) updateData.autoAiEnabled = v.auto_ai_enabled;

    if (v.status === 'completed') {
      updateData.completedAt = new Date();
      updateData.missedDays = 0;
    }

    const [row] = await db.update(followUps)
      .set(updateData)
      .where(and(
        eq(followUps.id, id),
        eq(followUps.tenantId, ctx.tenantId),
        isNull(followUps.deletedAt),
        ...(fromStatus !== undefined ? [eq(followUps.status, fromStatus)] : []),
      ))
      .returning();

    if (!row) {
      return NextResponse.json(
        { error: `Follow-up status changed concurrently — cannot update from '${fromStatus}'. Reload and retry.` },
        { status: 409 }
      );
    }

    return NextResponse.json({ data: stripTenantId(row) });
 
 
  } catch (err) {
    void logError({ error: err, context: 'tenant/follow-ups/[id] PATCH' });
    return apiError(err);
  }
});

 
 
export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'followUps', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tasks.delete');
    if (deny) return deny;

    const id = (await params).id;

    const [row] = await db.update(followUps)
      .set({
        deletedAt: new Date(),
        deletedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(and(
        eq(followUps.id, id),
        eq(followUps.tenantId, ctx.tenantId),
        isNull(followUps.deletedAt)
      ))
      .returning({ id: followUps.id });

    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    return NextResponse.json({ ok: true, message: 'Follow-up deleted.' });
 
 
  } catch (err) {
    void logError({ error: err, context: 'tenant/follow-ups/[id] DELETE' });
    return apiError(err);
  }
});
