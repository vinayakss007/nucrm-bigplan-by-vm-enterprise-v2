/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { requireModule } from '@/lib/modules/gate';
import { db } from '@/drizzle/db';
import { visitors } from '@/drizzle/schema/visitors';
import { eq, and, sql, isNull, isNotNull, gte, lte, asc, desc } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const gate = await requireModule(ctx.tenantId, 'ai-assistant', ctx.isSuperAdmin);
    if (gate) return gate;

    const { searchParams } = new URL(req.url);
    const filter = searchParams.get('filter'); // 'identified' | 'anonymous' | null
    const minScore = searchParams.get('min_score');
    const maxScore = searchParams.get('max_score');

    // #4499: this table is fed by anonymous tracking, so it grows without
    // bound — always paginate (default 50, max 200) instead of returning
    // every row. Non-numeric scores are ignored rather than bound as NaN.
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 200 });
    const sortParam = searchParams.get('sort');
    const sortColumn = sortParam === 'score' ? visitors.score : visitors.lastSeenAt;
    const orderBy = searchParams.get('order') === 'asc' ? asc(sortColumn) : desc(sortColumn);

    const conditions = [eq(visitors.tenantId, ctx.tenantId), isNull(visitors.deletedAt)];

    if (filter === 'identified') {
      conditions.push(isNotNull(visitors.identifiedContactId));
    } else if (filter === 'anonymous') {
      conditions.push(isNull(visitors.identifiedContactId));
    }

    const minScoreValue = minScore ? parseInt(minScore, 10) : NaN;
    if (Number.isFinite(minScoreValue)) {
      conditions.push(gte(visitors.score, minScoreValue));
    }
    const maxScoreValue = maxScore ? parseInt(maxScore, 10) : NaN;
    if (Number.isFinite(maxScoreValue)) {
      conditions.push(lte(visitors.score, maxScoreValue));
    }

    const where = and(...conditions);

    const [data, [statsRow]] = await Promise.all([
      db
        .select()
        .from(visitors)
        .where(where)
        .orderBy(orderBy)
        .limit(limit)
        .offset(offset),
      db
        .select({
          total: sql<number>`count(*)::int`,
          identified: sql<number>`count(${visitors.identifiedContactId})::int`,
          avgScore: sql<number>`coalesce(avg(${visitors.score}), 0)`,
        })
        .from(visitors)
        .where(where),
    ]);

    const total = statsRow?.total ?? 0;
    const identified = statsRow?.identified ?? 0;

    return NextResponse.json({
      data,
      total,
      limit,
      offset,
      hasMore: offset + data.length < total,
      // Aggregates over the same filtered set, computed in SQL so the
      // stat cards stay correct now that rows are paginated.
      stats: {
        total,
        identified,
        anonymous: total - identified,
        avgScore: Math.round(Number(statsRow?.avgScore ?? 0)),
      },
    });


  } catch (err) {
    return apiError(err);
  }
});
