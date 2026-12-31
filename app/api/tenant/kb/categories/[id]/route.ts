/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { kbCategories } from '@/drizzle/schema';
import { eq, and } from 'drizzle-orm';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { kbCategoryUpdateBodySchema } from '@/lib/api/schemas/api-b-2';
import { withApiRoute } from '@/lib/api/with-api-route';

export const PATCH = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'kbCategories', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tickets.manage');
    if (deny) return deny;

    const { id } = await params;
    const parsed = validateBody(kbCategoryUpdateBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, kbCategories, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;
 
 
    const updates: Partial<typeof kbCategories.$inferInsert> = { updatedAt: new Date() };
    if (body['name']) updates['name'] = body['name'];
    if (body['description'] !== undefined) updates['description'] = body['description'];
    if (body['icon']) updates['icon'] = body['icon'];
    if (body['order'] !== undefined) updates['order'] = body['order'];
    if (body['slug']) updates['slug'] = body['slug'];

    await db.update(kbCategories).set(updates)
      .where(and(eq(kbCategories.tenantId, ctx.tenantId), eq(kbCategories.id, id)));
    return NextResponse.json({ success: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'kbCategories', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tickets.manage');
    if (deny) return deny;

    const { id } = await params;
    await db.update(kbCategories).set({ deletedAt: new Date() })
      .where(and(eq(kbCategories.tenantId, ctx.tenantId), eq(kbCategories.id, id)));
    return NextResponse.json({ success: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});
