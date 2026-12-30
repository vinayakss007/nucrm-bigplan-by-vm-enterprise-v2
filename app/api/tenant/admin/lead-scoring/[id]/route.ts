/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Lead Scoring Rule (admin only)
 *
 *   PATCH  /api/tenant/admin/lead-scoring/[id]      — update rule
 *   DELETE /api/tenant/admin/lead-scoring/[id]      — soft-delete rule
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { leadScoringRules } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { leadScoringRuleUpdateBodySchema } from '@/lib/api/schemas/rest-1';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantId } from '@/lib/api/strip-tenant-id';

export const PATCH = withApiRoute(async (req: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'leads', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const { id } = await params;
    let raw: unknown;
    try { raw = await readJsonBody(req); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
    const parsed = validateBody(leadScoringRuleUpdateBodySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;
    const { factor, weight, condition, active } = body;

    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = body.expectedUpdatedAt ?? body._updated_at;
    const guard = await concurrencyGuard(db, leadScoringRules, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    const [row] = await db
      .update(leadScoringRules)
      .set({
        ...(typeof factor === 'string' ? { factor: factor.trim().slice(0, 500) } : {}),
        ...(typeof weight === 'number' ? { weight } : {}),
        ...(typeof condition === 'string' ? { condition: condition.trim().slice(0, 1000) } : {}),
        ...(typeof active === 'boolean' ? { active } : {}),
        updatedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(
        eq(leadScoringRules.id, id),
        eq(leadScoringRules.tenantId, ctx.tenantId),
        isNull(leadScoringRules.deletedAt)
      ))
      .returning();

    if (!row) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'update_lead_scoring_rule', entityType: 'lead_scoring_rule',
      entityId: id, newData: body,
    });

    return NextResponse.json({ rule: stripTenantId(row as unknown as Record<string, unknown>) });
  } catch (err) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'leads', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const { id } = await params;
    const [row] = await db
      .update(leadScoringRules)
      .set({
        deletedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(
        eq(leadScoringRules.id, id),
        eq(leadScoringRules.tenantId, ctx.tenantId),
        isNull(leadScoringRules.deletedAt)
      ))
      .returning();

    if (!row) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'delete_lead_scoring_rule', entityType: 'lead_scoring_rule',
      entityId: id,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
});
