/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createKbCategorySchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { kbCategories } from '@/drizzle/schema';
import { eq, and, asc, isNull } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tickets.view');
    if (deny) return deny;
    const fullRows = await db.select()
      .from(kbCategories)
      .where(and(eq(kbCategories.tenantId, ctx.tenantId), isNull(kbCategories.deletedAt)))
      .orderBy(asc(kbCategories.order));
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

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'kbCategories', 'post');
    if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tickets.manage');
    if (deny) return deny;
    const body = await readJsonBody(request);
    const validated = validateBody(createKbCategorySchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const slug = v.slug || v.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    const [row] = await db.insert(kbCategories).values({
      tenantId: ctx.tenantId, createdBy: ctx.userId,
      name: v.name, slug, description: v.description, icon: body.icon || null, order: v.order || 0,
    }).returning();
    const { tenantId: _tenantId, ...safeRow } = (row ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeRow }, { status: 201 });
 
 
  } catch (err) {
    return apiError(err);
  }
});
