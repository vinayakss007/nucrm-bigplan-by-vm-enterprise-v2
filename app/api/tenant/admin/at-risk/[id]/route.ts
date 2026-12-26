/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * At-Risk Detection Rule (admin only)
 *
 *   PATCH  /api/tenant/admin/at-risk/[id]      — update rule
 *   DELETE /api/tenant/admin/at-risk/[id]      — soft-delete rule
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { atRiskRules } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateAtRiskRuleSchema } from '@/lib/api/schemas';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantId } from '@/lib/api/strip-tenant-id';

export const PATCH = withApiRoute(async (req: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'reports', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });
    const { id } = await params;

    const body = await readJsonBody(req);
    const validated = validateBody(updateAtRiskRuleSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, atRiskRules, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    const [row] = await db.update(atRiskRules)
      .set({
        stageId: v.stage_id !== undefined ? (v.stage_id || null) : undefined,
        maxDaysIdle: v.max_days_idle,
        maxDaysInStage: v.max_days_in_stage,
        sentimentThreshold: v.sentiment_threshold,
        description: v.description,
        active: v.active,
        metadata: v.metadata,
        updatedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(
        eq(atRiskRules.id, id),
        eq(atRiskRules.tenantId, ctx.tenantId),
        isNull(atRiskRules.deletedAt)
      ))
      .returning();

    if (!row) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'update_at_risk_rule',
      entityType: 'at_risk_rule',
      entityId: row.id,
      newData: row,
    });

    return NextResponse.json(stripTenantId(row));
  } catch (error) {
    return apiError(error);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'reports', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });
    const { id } = await params;

    const [row] = await db.update(atRiskRules)
      .set({
        deletedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(
        eq(atRiskRules.id, id),
        eq(atRiskRules.tenantId, ctx.tenantId),
        isNull(atRiskRules.deletedAt)
      ))
      .returning();

    if (!row) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'delete_at_risk_rule',
      entityType: 'at_risk_rule',
      entityId: row.id,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return apiError(error);
  }
});
