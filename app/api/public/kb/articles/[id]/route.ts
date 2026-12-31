/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { kbArticles, kbCategories } from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { resolvePortalIdentity } from '@/lib/portal-auth';
import { checkRateLimit } from '@/lib/rate-limit';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { logError } from '@/lib/errors-server';
import { apiFail } from '@/lib/api/api-envelope';
import { isUuid } from '@/lib/id';
import { kbArticleFeedbackBodySchema } from '@/lib/api/schemas/api-a-1';

/**
 * Public KB article detail — DECISION (#2284, follow-up to #2221 / PR #2283):
 * the list route was scoped to the caller's server-validated portal identity,
 * but this detail route still resolved any article by UUID with only a
 * status='published' filter, so a guessed article id leaked another tenant's
 * KB content (and draft/archived rows never reached here, but the tenant gap
 * did). Same mechanism as /api/public/tickets and the list route:
 * resolvePortalIdentity (httpOnly cookie or x-portal-token), anonymous -> 401,
 * and the WHERE clause mirrors the list predicate exactly
 * (tenant_id + status='published' + deleted_at IS NULL). Anything that does
 * not match — other tenant, draft, archived, soft-deleted, missing — gets an
 * identical 404 so this is not an existence oracle. Legitimately-public rows
 * keep the exact same { data: article } response shape.
 *
 * #2284 proved the tenant and #2417 bounded the writes; neither could make the
 * route read anything. `kb_articles` is `tenant_isolation`-policyed and this
 * handler set no context, so the article was invisible (404) and the `views + 1`
 * UPDATE below matched no row — a counter that never moved was the tell (#2446).
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    // This handler writes (`views + 1`) on a read route, so this ceiling is
    // what bounds view-count inflation (#2417). Incrementing from a beacon
    // instead would be the better shape, but it changes what `views` means to
    // tenants, so it is not decided here.
    const limited = await checkRateLimit(request, { action: 'public-kb-view', max: 30, windowMinutes: 1 });
    if (limited) return limited;

    const identity = await resolvePortalIdentity(request);
    if (!identity) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const { id } = await params;
    // A malformed id reached the uuid cast and answered 500 (and filed an error) instead of 404.
    if (!isUuid(id)) return NextResponse.json(apiFail('NOT_FOUND', 'Article not found'), { status: 404 });

    // One transaction, because the read that proves the row is public and the
    // write that counts the view must see the same tenant — and the response is
    // built outside it, so a 404 branch never returns holding an open
    // transaction.
    const article = await withTenantContext(identity.tenantId, NO_USER_SENTINEL, async (tx) => {
      const [row] = await tx.select({
        id: kbArticles.id, title: kbArticles.title, slug: kbArticles.slug,
        content: kbArticles.content, excerpt: kbArticles.excerpt,
        views: kbArticles.views, createdAt: kbArticles.createdAt,
        categoryName: kbCategories.name,
      })
        .from(kbArticles)
        .leftJoin(kbCategories, eq(kbCategories.id, kbArticles.categoryId))
        .where(and(
          eq(kbArticles.id, id),
          eq(kbArticles.tenantId, identity.tenantId),
          eq(kbArticles.status, 'published'),
          isNull(kbArticles.deletedAt),
        ))
        .limit(1);

      if (!row) return null;

      // id was already proven to be a published, live, same-tenant row above,
      // but re-assert tenant + published + tombstone on the write so the view
      // cannot be counted on a row that changed between the read and here.
      await tx.update(kbArticles)
        .set({ views: sql`${kbArticles.views} + 1` })
        .where(and(
          eq(kbArticles.id, id),
          eq(kbArticles.tenantId, identity.tenantId),
          eq(kbArticles.status, 'published'),
          isNull(kbArticles.deletedAt),
        ));

      return row;
    });

    if (!article) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    return NextResponse.json({ data: article });
  } catch (err) {
    // #2825: this answered 404 for EVERY throw, so "the read failed" and "no
    // such published article" shared a status. 404 stays reserved for the
    // `!article` exit above — that is the branch carrying #2284's
    // anti-enumeration property (a foreign id and a missing id both land there).
    void logError({
      error: err,
      context: 'public/kb/articles/[id]',
      level: 'warning',
      requestUrl: request.url,
      requestMethod: 'GET',
    });
    return NextResponse.json({ error: 'Failed to load article' }, { status: 500 });
  }
}

/** Portal KB helpfulness feedback (#4128). Tenant is resolved from the portal identity. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const limited = await checkRateLimit(request, { action: 'public-kb-feedback', max: 10, windowMinutes: 10 });
    if (limited) return limited;

    const identity = await resolvePortalIdentity(request);
    if (!identity) return NextResponse.json(apiFail('UNAUTHORIZED', 'Authentication required'), { status: 401 });

    // #5308: the schema replaces the hand-rolled check; a bad body keeps the
    // INVALID_ACTION envelope the portal client already handles.
    const parsed = kbArticleFeedbackBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(apiFail('INVALID_ACTION', 'Invalid action'), { status: 400 });
    }
    const { action } = parsed.data;

    const { id } = await params;
    // A malformed id reached the uuid cast and answered 500 (and filed an error) instead of 404.
    if (!isUuid(id)) return NextResponse.json(apiFail('NOT_FOUND', 'Article not found'), { status: 404 });
    const counted = await withTenantContext(identity.tenantId, NO_USER_SENTINEL, async (tx) => {
      const [row] = await tx.select({ id: kbArticles.id }).from(kbArticles).where(and(
        eq(kbArticles.id, id),
        eq(kbArticles.tenantId, identity.tenantId),
        eq(kbArticles.status, 'published'),
        isNull(kbArticles.deletedAt),
      )).limit(1);
      if (!row) return false;
      await tx.update(kbArticles)
        .set(action === 'helpful'
          ? { helpful: sql`${kbArticles.helpful} + 1` }
          : { notHelpful: sql`${kbArticles.notHelpful} + 1` })
        .where(and(
          eq(kbArticles.id, id),
          eq(kbArticles.tenantId, identity.tenantId),
          eq(kbArticles.status, 'published'),
          isNull(kbArticles.deletedAt),
        ));
      return true;
    });

    if (!counted) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    return NextResponse.json({ data: { ok: true } });
  } catch (err) {
    void logError({
      error: err,
      context: 'public/kb/articles/[id] POST',
      level: 'warning',
      requestUrl: request.url,
      requestMethod: 'POST',
    });
    return NextResponse.json(apiFail('FEEDBACK_FAILED', 'Could not record feedback'), { status: 500 });
  }
}
