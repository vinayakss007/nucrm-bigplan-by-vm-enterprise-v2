/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { cannedResponses } from '@/drizzle/schema';
import { eq, and, desc, sql, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { readJsonBody } from '@/lib/api/validate';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';

const createCannedSchema = z.object({
  category: z.string().min(1).max(100),
  title: z.string().min(1).max(200),
  content: z.string().min(1),
  shortcut: z.string().max(50).optional(),
});

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const permErr = requirePerm(ctx, 'settings.manage');
    if (permErr) return permErr;

    const { searchParams } = new URL(request.url);
    const category = searchParams.get('category');
    const search = searchParams.get('search');

    // #2291: DELETE soft-deletes (sets deletedAt); the list must hide tombstones.
    const conditions = [eq(cannedResponses.tenantId, ctx.tenantId), isNull(cannedResponses.deletedAt)];
    if (category) conditions.push(eq(cannedResponses.category, category));
    if (search) conditions.push(sql`${cannedResponses.title} ilike ${'%' + search + '%'}`);

    const fullRows = await db.select()
      .from(cannedResponses)
      .where(and(...conditions))
      .orderBy(desc(cannedResponses.createdAt));

    // #5061: full-row read; the tenant key never leaves the API.
    const data = fullRows.map((row) => {
      const { tenantId: _tenantId, ...safe } = row as typeof row & { tenantId?: string };
      return safe;
    });
    return NextResponse.json({ data });
  } catch (err: unknown) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'cannedResponses', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const permErr = requirePerm(ctx, 'settings.manage');
    if (permErr) return permErr;

    const body = await readJsonBody(request);
    const validated = createCannedSchema.safeParse(body);
    if (!validated.success) {
      return NextResponse.json({ error: validated.error.flatten().fieldErrors }, { status: 400 });
    }

    const [row] = await db.insert(cannedResponses).values({
      tenantId: ctx.tenantId,
      category: validated.data.category,
      title: validated.data.title,
      content: validated.data.content,
      shortcut: validated.data.shortcut || null,
      createdBy: ctx.userId,
    }).returning();

    const { tenantId: _tenantId, ...safeRow } = (row ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeRow }, { status: 201 });
  } catch (err: unknown) {
    return apiError(err);
  }
});
