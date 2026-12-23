/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET    /api/tenant/email-templates/[id]  — get one template
 * PATCH  /api/tenant/email-templates/[id]  — update a template
 * DELETE /api/tenant/email-templates/[id]  — soft-delete a template
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { emailTemplates } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateEmailTemplateSchema } from '@/lib/api/schemas';
import { withConcurrencyGuard } from '@/lib/concurrency';
import { updatedAtMs } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { withSoftDelete } from '@/lib/db/soft-delete';

export const GET = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const { id } = await params;

    const row = await db.query.emailTemplates.findFirst({
      where: and(
        eq(emailTemplates.id, id),
        eq(emailTemplates.tenantId, ctx.tenantId),
        isNull(emailTemplates.deletedAt)
      ),
      columns: {
        id: true,
        name: true,
        subject: true,
        bodyHtml: true,
        category: true,
        createdAt: true,
        updatedAt: true,
      }
    });

    if (!row) return NextResponse.json({ error: 'Template not found' }, { status: 404 });
    return NextResponse.json({ data: row });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'emailTemplates', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;
    const { id } = await params;
    const rawBody = await readJsonBody(request);
    const validated = validateBody(updateEmailTemplateSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

 
 
    const updateData: Partial<typeof emailTemplates.$inferInsert> = { updatedAt: new Date() };
    if (v.name     !== undefined) updateData.name = v.name.trim();
    if (v.subject  !== undefined) updateData.subject = v.subject.trim();
    if (v.body     !== undefined) updateData.bodyHtml = v.body.trim();
    if (v.category !== undefined) updateData.category = v.category;

    if (Object.keys(updateData).length <= 1) {
      return NextResponse.json({ error: 'No fields to update' }, { status: 400 });
    }

    const existing = await db.query.emailTemplates.findFirst({
      where: and(
        eq(emailTemplates.id, id),
        eq(emailTemplates.tenantId, ctx.tenantId),
        isNull(emailTemplates.deletedAt)
      ),
      columns: { updatedAt: true },
    });
    if (!existing) return NextResponse.json({ error: 'Template not found' }, { status: 404 });

    const [row] = await withConcurrencyGuard(
      () => db.update(emailTemplates)
        .set(updateData)
        .where(and(
          eq(emailTemplates.id, id),
          eq(emailTemplates.tenantId, ctx.tenantId),
          isNull(emailTemplates.deletedAt),
          updatedAtMs(emailTemplates, existing.updatedAt!)
        ))
        .returning({
          id: emailTemplates.id,
          name: emailTemplates.name,
          subject: emailTemplates.subject,
          bodyHtml: emailTemplates.bodyHtml,
          category: emailTemplates.category,
          updatedAt: emailTemplates.updatedAt,
        }),
      'EmailTemplate',
      existing.updatedAt!
    );

    if (!row) return NextResponse.json({ error: 'Template not found' }, { status: 404 });
    return NextResponse.json({ data: row });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'emailTemplates', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;
    const { id } = await params;

    const [row] = await withSoftDelete((tx) => tx.update(emailTemplates)
      .set({ deletedAt: new Date() })
      .where(and(
        eq(emailTemplates.id, id),
        eq(emailTemplates.tenantId, ctx.tenantId),
        isNull(emailTemplates.deletedAt)
      ))
      .returning({ id: emailTemplates.id }));

    if (!row) return NextResponse.json({ error: 'Template not found' }, { status: 404 });
    return NextResponse.json({ ok: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});
