/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Segment membership (#1633).
 *   GET  /api/tenant/segments/[id]/members  — list the cached member ids
 *   POST /api/tenant/segments/[id]/members  — refresh: re-evaluate the segment's
 *        filters and materialize the result into `segment_members`, updating
 *        `segments.last_refreshed_at`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { segments, segmentMembers } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { isEntityId } from '@/lib/id';
import { evaluateSegment, isSegmentEntityType, SegmentFilterError } from '@/lib/segments/evaluate';
import { apiFail } from '@/lib/api/api-envelope';

async function loadSegment(id: string, tenantId: string) {
  // #2291: a soft-deleted segment 404s its member list/count and refresh.
  const [seg] = await db
    .select()
    .from(segments)
    .where(and(eq(segments.id, id), eq(segments.tenantId, tenantId), isNull(segments.deletedAt)))
    .limit(1);
  return seg;
}

export const GET = withApiRoute(
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    try {
      const ctx = await requireAuth(req);
      if (ctx instanceof NextResponse) return ctx;
      // The member cache is what `enroll` feeds into `sequence_enrollments` (#3148).
      const deny = requirePerm(ctx, 'segments.view');
      if (deny) return deny;
      const { id } = await params;
      // #2781 — the handler's own catch would turn this segment's uuid cast into a 500.
      if (!isEntityId(id)) return NextResponse.json(apiFail('NOT_FOUND', 'Segment not found'), { status: 404 });

      const seg = await loadSegment(id, ctx.tenantId);
      if (!seg) return NextResponse.json(apiFail('NOT_FOUND', 'Segment not found'), { status: 404 });

      const rows = await db
        .select({ entityId: segmentMembers.entityId, addedAt: segmentMembers.addedAt })
        .from(segmentMembers)
        .where(and(eq(segmentMembers.segmentId, id), eq(segmentMembers.tenantId, ctx.tenantId)));

      return NextResponse.json({
        data: rows.map((r) => r.entityId),
        meta: {
          count: rows.length,
          entity_type: seg.entityType,
          last_refreshed_at: seg.lastRefreshedAt,
        },
      });
    } catch (err) {
      await logError({ error: err, context: 'segments/[id]/members GET', requestMethod: 'GET' });
      return NextResponse.json(apiFail('INTERNAL_ERROR', 'Internal server error'), { status: 500 });
    }
  },
);

export const POST = withApiRoute(
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    try {
      const limited = await rateLimitMutating(req, 'segments', 'post');
      if (limited) return limited;

      const ctx = await requireAuth(req);
      if (ctx instanceof NextResponse) return ctx;
      const deny = requirePerm(ctx, 'segments.manage');
      if (deny) return deny;
      const { id } = await params;
      // #2781 — the handler's own catch would turn this segment's uuid cast into a 500.
      if (!isEntityId(id)) return NextResponse.json(apiFail('NOT_FOUND', 'Segment not found'), { status: 404 });

      const seg = await loadSegment(id, ctx.tenantId);
      if (!seg) return NextResponse.json(apiFail('NOT_FOUND', 'Segment not found'), { status: 404 });

      if (!isSegmentEntityType(seg.entityType)) {
        return NextResponse.json(apiFail('UNPROCESSABLE_ENTITY', `Segment entity type "${seg.entityType}" is not supported for evaluation`), { status: 422 });
      }

      // Evaluate filters -> matching ids (tenant-scoped, soft-delete excluded).
      let matchedIds: string[];
      try {
        matchedIds = await evaluateSegment({
          tenantId: ctx.tenantId,
          entityType: seg.entityType,
          config: seg.config,
        });
      } catch (e) {
        if (e instanceof SegmentFilterError) {
          return NextResponse.json(apiFail('UNPROCESSABLE_ENTITY', `Invalid segment filters: ${e.message}`), { status: 422 });
        }
        throw e;
      }

      // Materialize atomically: replace the cache, then stamp last_refreshed_at.
      const refreshedAt = new Date();
      await db.transaction(async (tx) => {
        await tx
          .delete(segmentMembers)
          .where(and(eq(segmentMembers.segmentId, id), eq(segmentMembers.tenantId, ctx.tenantId)));

        if (matchedIds.length) {
          await tx.insert(segmentMembers).values(
            matchedIds.map((entityId) => ({
              segmentId: id,
              tenantId: ctx.tenantId,
              entityId,
            })),
          );
        }

        await tx
          .update(segments)
          .set({ lastRefreshedAt: refreshedAt, updatedAt: refreshedAt })
          .where(and(eq(segments.id, id), eq(segments.tenantId, ctx.tenantId)));
      });

      await logAudit({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        action: 'refresh',
        entityType: 'segment',
        entityId: id,
        newData: { member_count: matchedIds.length },
      });

      return NextResponse.json({
        ok: true,
        data: { member_count: matchedIds.length, last_refreshed_at: refreshedAt },
      });
    } catch (err) {
      await logError({ error: err, context: 'segments/[id]/members POST', requestMethod: 'POST' });
      return NextResponse.json(apiFail('INTERNAL_ERROR', 'Internal server error'), { status: 500 });
    }
  },
);
