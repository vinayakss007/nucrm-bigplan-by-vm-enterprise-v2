/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { kbArticles, kbCategories } from '@/drizzle/schema';
import { eq, and, sql, isNull } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { kbArticleUpdateBodySchema } from '@/lib/api/schemas/api-b-2';
import { kbArticleFeedbackBodySchema } from '@/lib/api/schemas/api-a-1';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';

export const GET = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tickets.view');
    if (deny) return deny;

    const { id } = await params;

    const [article] = await db.select({
      id: kbArticles.id, title: kbArticles.title, slug: kbArticles.slug,
      content: kbArticles.content, excerpt: kbArticles.excerpt,
      status: kbArticles.status, views: kbArticles.views,
      helpful: kbArticles.helpful, notHelpful: kbArticles.notHelpful,
      tags: kbArticles.tags, createdAt: kbArticles.createdAt,
      publishedAt: kbArticles.publishedAt,
      categoryName: kbCategories.name, categoryId: kbArticles.categoryId,
    })
    .from(kbArticles)
    .leftJoin(kbCategories, eq(kbCategories.id, kbArticles.categoryId))
    .where(and(eq(kbArticles.tenantId, ctx.tenantId), eq(kbArticles.id, id), isNull(kbArticles.deletedAt)))
    .limit(1);

    if (!article) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // Increment view count. Re-assert what the read above proved: the same
    // tenant and a live row. RLS is the backstop, not the only guard — and a
    // tombstone landing in the gap must not collect a view.
    await db.update(kbArticles)
      .set({ views: sql`${kbArticles.views} + 1` })
      .where(and(
        eq(kbArticles.id, id),
        eq(kbArticles.tenantId, ctx.tenantId),
        isNull(kbArticles.deletedAt),
      ));

    return NextResponse.json({ data: article });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'kbArticles', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tickets.manage');
    if (deny) return deny;

    const { id } = await params;
    const parsed = validateBody(kbArticleUpdateBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

    const expectedUpdatedAt = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, kbArticles, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;
 
 
    const updates: Partial<typeof kbArticles.$inferInsert> = {};
    if (body['title']) updates['title'] = body['title'];
    if (body['content']) updates['content'] = body['content'];
    if (body['excerpt'] !== undefined) updates['excerpt'] = body['excerpt'];
    if (body['status']) updates['status'] = body['status'];
    if (body['category_id'] !== undefined) updates['categoryId'] = body['category_id'];
    if (body['tags']) updates['tags'] = body['tags'];
    if (body['slug']) updates['slug'] = body['slug'];
    if (body['status'] === 'published') updates['publishedAt'] = new Date();
    updates['updatedAt'] = new Date();

    await db.update(kbArticles).set(updates).where(and(eq(kbArticles.tenantId, ctx.tenantId), eq(kbArticles.id, id), isNull(kbArticles.deletedAt)));
    return NextResponse.json({ success: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'kbArticles', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tickets.manage');
    if (deny) return deny;

    const { id } = await params;
    await db.update(kbArticles).set({ deletedAt: new Date() })
      .where(and(eq(kbArticles.tenantId, ctx.tenantId), eq(kbArticles.id, id), isNull(kbArticles.deletedAt)));
    return NextResponse.json({ success: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'tickets.view');
    if (deny) return deny;

    const { id } = await params;
    const parsed = validateBody(kbArticleFeedbackBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

    if (body.action === 'helpful') {
      await db.update(kbArticles)
        .set({ helpful: sql`${kbArticles.helpful} + 1` })
        .where(and(eq(kbArticles.tenantId, ctx.tenantId), eq(kbArticles.id, id), isNull(kbArticles.deletedAt)));
    } else if (body.action === 'not_helpful') {
      await db.update(kbArticles)
        .set({ notHelpful: sql`${kbArticles.notHelpful} + 1` })
        .where(and(eq(kbArticles.tenantId, ctx.tenantId), eq(kbArticles.id, id), isNull(kbArticles.deletedAt)));
    } else {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }

    const [updated] = await db.select({ helpful: kbArticles.helpful, notHelpful: kbArticles.notHelpful })
      .from(kbArticles)
      .where(and(eq(kbArticles.id, id), eq(kbArticles.tenantId, ctx.tenantId), isNull(kbArticles.deletedAt)))
      .limit(1);

    return NextResponse.json({ success: true, data: updated });
 
 
  } catch (err) {
    return apiError(err);
  }
});
