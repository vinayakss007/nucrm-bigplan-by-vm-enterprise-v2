/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * At-Risk Detection Rules (admin only)
 *
 *   GET    /api/tenant/admin/at-risk           — list rules
 *   POST   /api/tenant/admin/at-risk           — create new rule
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { atRiskRules } from '@/drizzle/schema';
import { eq, and, isNull, desc } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { atRiskRuleSchema } from '@/lib/api/schemas';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const rules = await db.select()
      .from(atRiskRules)
      .where(and(
        eq(atRiskRules.tenantId, ctx.tenantId),
        isNull(atRiskRules.deletedAt)
      ))
      .orderBy(desc(atRiskRules.createdAt));

    // #5061: full-row select; the tenant key never leaves the API. Same bare-array shape.
    return NextResponse.json(stripTenantIdMany(rules));
  } catch (error) {
    return apiError(error);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'atrisk', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const body = await readJsonBody(req);
    const validated = validateBody(atRiskRuleSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const [row] = await db.insert(atRiskRules).values({
      tenantId: ctx.tenantId,
      stageId: v.stage_id || null,
      maxDaysIdle: v.max_days_idle,
      maxDaysInStage: v.max_days_in_stage,
      sentimentThreshold: v.sentiment_threshold,
      description: v.description,
      active: v.active,
      metadata: v.metadata,
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    }).returning();

    if (!row) return NextResponse.json({ error: 'Failed to create rule' }, { status: 500 });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'create_at_risk_rule',
      entityType: 'at_risk_rule',
      entityId: row.id,
      newData: row,
    });

    return NextResponse.json(stripTenantId(row));
  } catch (error) {
    return apiError(error);
  }
});
