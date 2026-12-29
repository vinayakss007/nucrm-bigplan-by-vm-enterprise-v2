/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Lead Scoring Rules (admin only)
 *
 *   GET    /api/tenant/admin/lead-scoring           — list rules
 *   POST   /api/tenant/admin/lead-scoring           — create new rule
 *   PATCH  /api/tenant/admin/lead-scoring           — update rule (active, weight, factor)
 *   DELETE /api/tenant/admin/lead-scoring?id=uuid   — soft-delete
 *
 * These rules are used by the AI lead scoring engine to evaluate and rank leads.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { requireFeatureFlag } from '@/lib/feature-flags';
import { db } from '@/drizzle/db';
import { leadScoringRules } from '@/drizzle/schema/ai';
import { eq, and, isNull, desc, asc } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createLeadScoringRuleSchema, updateLeadScoringRuleSchema } from '@/lib/api/schemas';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { concurrencyGuard, updatedAtMs } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });
    const flagDenied = await requireFeatureFlag('ai-lead-scoring', {
      tenantId: ctx.tenantId, userId: ctx.userId,
    });
    if (flagDenied) return flagDenied;

    const rows = await db
      .select()
      .from(leadScoringRules)
      .where(and(eq(leadScoringRules.tenantId, ctx.tenantId), isNull(leadScoringRules.deletedAt)))
      .orderBy(desc(leadScoringRules.weight), asc(leadScoringRules.sortOrder), desc(leadScoringRules.createdAt));

    return NextResponse.json({ rules: stripTenantIdMany(rows) });
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });
    const flagDenied = await requireFeatureFlag('ai-lead-scoring', {
      tenantId: ctx.tenantId, userId: ctx.userId,
    });
    if (flagDenied) return flagDenied;

    let body;
    try { body = await readJsonBody(req); } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
    const parsed = validateBody(createLeadScoringRuleSchema, body);
    if (parsed instanceof NextResponse) return parsed;

    const [row] = await db.insert(leadScoringRules).values({
      tenantId: ctx.tenantId,
      // Rule-engine columns (#2255 audit): this UI only manages factor/weight,
      // so mirror them to keep both read paths in agreement.
      name: parsed.data.factor,
      field: 'lead.factor',
      operator: 'set',
      value: parsed.data.condition ?? null,
      score: parsed.data.weight,
      isActive: parsed.data.active,
      factor: parsed.data.factor,
      weight: parsed.data.weight,
      condition: parsed.data.condition ?? null,
      sortOrder: parsed.data.sortOrder,
      active: parsed.data.active,
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    }).returning();

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'create_lead_scoring_rule', entityType: 'lead_scoring_rule',
      entityId: row?.id, newData: { factor: parsed.data.factor, weight: parsed.data.weight },
    });

    return NextResponse.json({ rule: stripTenantId(row as unknown as Record<string, unknown>) });
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'leads', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });
    const flagDenied = await requireFeatureFlag('ai-lead-scoring', {
      tenantId: ctx.tenantId, userId: ctx.userId,
    });
    if (flagDenied) return flagDenied;

    let body;
    try { body = await readJsonBody(req); } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
    const parsed = validateBody(updateLeadScoringRuleSchema, body);
    if (parsed instanceof NextResponse) return parsed;

    const guardResult = await concurrencyGuard(db, leadScoringRules, body.id, ctx.tenantId, (body as Record<string, unknown>).expectedUpdatedAt as string | Date | null | undefined);
    if (guardResult) return guardResult;

    const updateData: Record<string, unknown> = {
      updatedBy: ctx.userId,
    };

    if (parsed.data.factor !== undefined) updateData.factor = parsed.data.factor;
    if (parsed.data.weight !== undefined) updateData.weight = parsed.data.weight;
    if (parsed.data.condition !== undefined) updateData.condition = parsed.data.condition;
    if (parsed.data.sortOrder !== undefined) updateData.sortOrder = parsed.data.sortOrder;
    if (parsed.data.active !== undefined) updateData.active = parsed.data.active;

    const [row] = await db
      .update(leadScoringRules)
      .set(updateData)
      .where(and(eq(leadScoringRules.id, body.id), eq(leadScoringRules.tenantId, ctx.tenantId)))
      .returning();

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Rule not found'), { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'update_lead_scoring_rule', entityType: 'lead_scoring_rule',
      entityId: row.id, newData: updateData,
    });

    return NextResponse.json({ rule: stripTenantId(row as unknown as Record<string, unknown>) });
  } catch (err) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'leads', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });
    const flagDenied = await requireFeatureFlag('ai-lead-scoring', {
      tenantId: ctx.tenantId, userId: ctx.userId,
    });
    if (flagDenied) return flagDenied;

    const id = req.nextUrl.searchParams.get('id');
    if (!id) return NextResponse.json(apiFail('BAD_REQUEST', 'id required'), { status: 400 });

    const [existing] = await db
      .select({ updatedAt: leadScoringRules.updatedAt })
      .from(leadScoringRules)
      .where(and(eq(leadScoringRules.id, id), eq(leadScoringRules.tenantId, ctx.tenantId)))
      .limit(1);
    if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Rule not found'), { status: 404 });

    const [row] = await db
      .update(leadScoringRules)
      .set({
        deletedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(eq(leadScoringRules.id, id), eq(leadScoringRules.tenantId, ctx.tenantId), updatedAtMs(leadScoringRules, existing.updatedAt!)))
      .returning();

    if (!row) return NextResponse.json(apiFail('CONFLICT', 'Conflicts with another update'), { status: 409 });

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'delete_lead_scoring_rule', entityType: 'lead_scoring_rule',
      entityId: row.id,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
});
