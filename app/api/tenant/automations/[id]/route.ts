/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm, requireModule } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { automations, automationRuns, users } from '@/drizzle/schema';
import { eq, and, desc, isNull } from 'drizzle-orm';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateAutomationSchema } from '@/lib/api/schemas';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { withSoftDelete } from '@/lib/db/soft-delete';
import { stripTenantId } from '@/lib/api/strip-tenant-id';

/**
 * GET /api/tenant/automations/[id]
 * Get automation details and recent runs
 */
export const GET = withApiRoute(async (req: NextRequest, 
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const modErr = await requireModule(ctx, 'automation-pro');
    if (modErr) return modErr;
    
    const { id } = await params;
    
    const automation = await db.query.automations.findFirst({
      where: and(
        eq(automations.id, id),
        eq(automations.tenantId, ctx.tenantId),
        isNull(automations.deletedAt)
      ),
    });

    if (!automation) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    let createdByName: string | null | undefined;
    if (automation.createdBy) {
      const creator = await db.query.users.findFirst({
        where: eq(users.id, automation.createdBy),
        columns: { fullName: true },
      });
      createdByName = creator?.fullName;
    }

    const runs = await db.query.automationRuns.findMany({
      where: eq(automationRuns.automationId, id),
      orderBy: [desc(automationRuns.createdAt)],
      limit: 20
    });

    // Map to legacy format for frontend compatibility if needed
    const recentRuns = runs.map(run => ({
      id: run.id,
      status: run.status,
      trigger_type: run.triggerEvent,
      actions_run: run.stepsCompleted,
      duration_ms: (run.metadata as Record<string, unknown>)?.duration_ms as number || 0,
      error: run.errorMessage,
      created_at: run.createdAt
    }));

    return NextResponse.json({
      data: {
        ...stripTenantId(automation),
        created_by_name: createdByName,
        recent_runs: recentRuns
      }
    });
 
 
  } catch (err) { 
    await logError({ error: err, context: 'automation GET', requestMethod: 'GET' });
    return apiError(err); 
  }
});

/**
 * PATCH /api/tenant/automations/[id]
 * Update automation
 */
export const PATCH = withApiRoute(async (req: NextRequest, 
  { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'automations', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    
    const modErr = await requireModule(ctx, 'automation-pro');
    if (modErr) return modErr;

    const deny = requirePerm(ctx, 'automations.manage');
    if (deny) return deny;

    const { id } = await params;
    const rawBody = await readJsonBody(req);
    const validated = validateBody(updateAutomationSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const body = validated.data;

    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = rawBody.expectedUpdatedAt ? new Date(rawBody.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, automations, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    // #2891: `trigger_type` and `trigger_config` were the only two fields read off `rawBody`,
    // i.e. the only two written without passing the schema — and both gates now read the
    // validated object, because `updateAutomationSchema` stopped synthesising create defaults
    // for keys the client never sent. `rawBody` stays for `expectedUpdatedAt`, which guards
    // rather than persists.
    if (body.name !== undefined) updateData['name'] = body.name;
    if (body.description !== undefined) updateData['description'] = body.description;
    if (body.is_active !== undefined) updateData['isActive'] = body.is_active;
    if (body.trigger_type !== undefined) updateData['triggerType'] = body.trigger_type;
    if (body.trigger_config !== undefined) updateData['triggerConfig'] = body.trigger_config;
    if (body.actions !== undefined) updateData['actions'] = body.actions;
    if (body.conditions !== undefined) updateData['conditions'] = body.conditions;

    const [row] = await db.update(automations)
      .set(updateData)
      .where(and(
        eq(automations.id, id),
        eq(automations.tenantId, ctx.tenantId),
        isNull(automations.deletedAt)
      ))
      .returning();

    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const { tenantId: _tenantId, ...safe } = row as typeof row & { tenantId?: string };
    return NextResponse.json({ data: safe });
 
 
  } catch (err) { 
    await logError({ error: err, context: 'automation PATCH', requestMethod: 'PATCH' });
    return apiError(err); 
  }
});

/**
 * DELETE /api/tenant/automations/[id]
 * Delete automation (soft delete)
 */
export const DELETE = withApiRoute(async (req: NextRequest, 
  { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'automations', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    
    const modErr = await requireModule(ctx, 'automation-pro');
    if (modErr) return modErr;

    const deny = requirePerm(ctx, 'automations.manage');
    if (deny) return deny;

    const { id } = await params;

    // #4930: 0146's tombstone WITH CHECK refuses the flipped deleted_at unless
    // the write opts in for its own transaction.
    const [deleted] = await withSoftDelete((tx) => tx.update(automations)
      .set({ 
        deletedAt: new Date(),
        deletedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(and(
        eq(automations.id, id),
        eq(automations.tenantId, ctx.tenantId),
        isNull(automations.deletedAt)
      ))
      .returning({ id: automations.id }));

    if (!deleted) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    return NextResponse.json({ ok: true });
 
 
  } catch (err) { 
    await logError({ error: err, context: 'automation DELETE', requestMethod: 'DELETE' });
    return apiError(err); 
  }
});
