/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET    /api/tenant/admin/ai-templates/[id]
 * PATCH  /api/tenant/admin/ai-templates/[id]
 * DELETE /api/tenant/admin/ai-templates/[id]    (soft-delete)
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { aiDraftTemplates } from '@/drizzle/schema/ai';
import { eq, and, isNull } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { aiTemplateUpdateBodySchema } from '@/lib/api/schemas/rest-1';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { stripTenantId } from '@/lib/api/strip-tenant-id';

const VALID_KINDS = new Set(['email', 'note', 'reply', 'call_prep']);

export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const { id } = await params;
    const row = await db.query.aiDraftTemplates.findFirst({
      where: and(eq(aiDraftTemplates.id, id), eq(aiDraftTemplates.tenantId, ctx.tenantId), isNull(aiDraftTemplates.deletedAt)),
    });
    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Template not found'), { status: 404 });
    return NextResponse.json({ template: stripTenantId(row as unknown as Record<string, unknown>) });
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'aiTemplates', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const { id } = await params;
    const existing = await db.query.aiDraftTemplates.findFirst({
      where: and(eq(aiDraftTemplates.id, id), eq(aiDraftTemplates.tenantId, ctx.tenantId), isNull(aiDraftTemplates.deletedAt)),
    });
    if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Template not found'), { status: 404 });

    let raw: unknown;
    try { raw = await readJsonBody(req); } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
    const parsed = validateBody(aiTemplateUpdateBodySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, aiDraftTemplates, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: ctx.userId };
    if (typeof body.name === 'string' && body.name.trim()) patch['name'] = body.name.trim().slice(0, 120);
    if (typeof body.description === 'string') patch['description'] = body.description.slice(0, 500);
    if (typeof body.kind === 'string') {
      if (!VALID_KINDS.has(body.kind)) return NextResponse.json(apiFail('BAD_REQUEST', 'invalid kind'), { status: 400 });
      patch['kind'] = body.kind;
    }
    if (body.entity_types !== undefined) {
      patch['entityTypes'] = Array.isArray(body.entity_types) ? body.entity_types.join(',') : String(body.entity_types);
    }
    if (typeof body.system_prompt === 'string' && body.system_prompt.trim()) {
      patch['systemPrompt'] = body.system_prompt.slice(0, 8000);
    }
    if (typeof body.user_prompt === 'string' && body.user_prompt.trim()) {
      patch['userPrompt'] = body.user_prompt.slice(0, 8000);
    }
    if (typeof body.tone === 'string') patch['tone'] = body.tone.slice(0, 50);
    if (typeof body.default_subject === 'string') patch['defaultSubject'] = body.default_subject.slice(0, 200);
    if (typeof body.active === 'boolean') patch['active'] = body.active;

    const [row] = await db.update(aiDraftTemplates).set(patch).where(and(eq(aiDraftTemplates.id, id), eq(aiDraftTemplates.tenantId, ctx.tenantId), isNull(aiDraftTemplates.deletedAt))).returning();

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'update_ai_draft_template', entityType: 'ai_draft_template',
      entityId: id, newData: { fields: Object.keys(patch) },
    });

    return NextResponse.json({ template: stripTenantId(row as unknown as Record<string, unknown>) });
  } catch (err) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'aiTemplates', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const { id } = await params;
    const existing = await db.query.aiDraftTemplates.findFirst({
      where: and(eq(aiDraftTemplates.id, id), eq(aiDraftTemplates.tenantId, ctx.tenantId), isNull(aiDraftTemplates.deletedAt)),
    });
    if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Template not found'), { status: 404 });

    await db.update(aiDraftTemplates)
      .set({ deletedAt: new Date(), updatedBy: ctx.userId })
      .where(and(eq(aiDraftTemplates.id, id), eq(aiDraftTemplates.tenantId, ctx.tenantId), isNull(aiDraftTemplates.deletedAt)));

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'delete_ai_draft_template', entityType: 'ai_draft_template',
      entityId: id, newData: { slug: existing.slug },
    });

    return NextResponse.json({ ok: true, id });
  } catch (err) {
    return apiError(err);
  }
});
