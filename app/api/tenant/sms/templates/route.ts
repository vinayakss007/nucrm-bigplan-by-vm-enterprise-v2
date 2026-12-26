/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { requireModule } from '@/lib/modules/gate';
import { db } from '@/drizzle/db';
import { smsTemplates } from '@/drizzle/schema/sms';
import { eq, and, desc, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { extractTemplateVariables } from '@/lib/sms';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';

const createTemplateSchema = z.object({
  name: z.string().min(1).max(255),
  body: z.string().min(1).max(1600),
});

const updateTemplateSchema = z.object({
  id: uuidIdSchema,
  name: z.string().min(1).max(255).optional(),
  body: z.string().min(1).max(1600).optional(),
});

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const moduleGate = await requireModule(ctx.tenantId, 'whatsapp-bot', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const fullRows = await db.select()
      .from(smsTemplates)
      .where(and(
        eq(smsTemplates.tenantId, ctx.tenantId),
        isNull(smsTemplates.deletedAt)
      ))
      .orderBy(desc(smsTemplates.createdAt));

    // #5061: full-row read; the tenant key never leaves the API.
    const data = fullRows.map((row) => {
      const { tenantId: _tenantId, ...safe } = row as typeof row & { tenantId?: string };
      return safe;
    });
    return NextResponse.json({ data });
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;

    const moduleGate = await requireModule(ctx.tenantId, 'whatsapp-bot', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const body = await readJsonBody(req);
    const validated = validateBody(createTemplateSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const variables = extractTemplateVariables(v.body);

    const [template] = await db.insert(smsTemplates).values({
      tenantId: ctx.tenantId,
      name: v.name,
      body: v.body,
      variables,
    }).returning();

    const { tenantId: _tenantId, ...safeTemplate } = (template ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeTemplate }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
});

export const PUT = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;

    const moduleGate = await requireModule(ctx.tenantId, 'whatsapp-bot', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const body = await readJsonBody(req);
    const validated = validateBody(updateTemplateSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const updates: Record<string, unknown> = {};
    if (v.name) updates['name'] = v.name;
    if (v.body) {
      updates['body'] = v.body;
      updates['variables'] = extractTemplateVariables(v.body);
    }

    const expectedUpdatedAt = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, smsTemplates, v.id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    const [updated] = await db.update(smsTemplates)
      .set(updates)
      .where(and(
        eq(smsTemplates.id, v.id),
        eq(smsTemplates.tenantId, ctx.tenantId)
      ))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: 'Template not found' }, { status: 404 });
    }

    const { tenantId: _tenantId, ...safeUpdated } = (updated ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeUpdated });
  } catch (err) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'smsTemplates', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;

    const moduleGate = await requireModule(ctx.tenantId, 'whatsapp-bot', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    // Soft delete
    const [deleted] = await db.update(smsTemplates)
      .set({ deletedAt: new Date() })
      .where(and(
        eq(smsTemplates.id, id),
        eq(smsTemplates.tenantId, ctx.tenantId)
      ))
      .returning({ id: smsTemplates.id });

    if (!deleted) {
      return NextResponse.json({ error: 'Template not found' }, { status: 404 });
    }

    return NextResponse.json({ data: { id: deleted.id, deleted: true } });
  } catch (err) {
    return apiError(err);
  }
});
