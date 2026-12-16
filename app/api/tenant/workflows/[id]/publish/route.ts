/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { requireAuth, can } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { workflows } from '@/drizzle/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { isEntityId } from '@/lib/id';
import { publishSnapshot } from '@/lib/automation/workflow-snapshot';

/**
 * POST /api/tenant/workflows/[id]/publish
 *
 * #4758: freeze the current graph into `metadata.published` and activate the
 * workflow. Production triggers run that snapshot (workflow-executor), while
 * the builder's Run/Test keep using the live draft, so editing cannot change
 * behaviour under a running automation.
 */
export const POST = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const limited = await rateLimitMutating(request, 'workflows', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!can(ctx, 'automations.manage')) {
      return NextResponse.json(apiFail('FORBIDDEN', 'Permission denied'), { status: 403 });
    }

    const { id } = await params;
    if (!isEntityId(id)) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    }

    const [workflow] = await db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, id), eq(workflows.tenantId, ctx.tenantId), isNull(workflows.deletedAt)))
      .limit(1);
    if (!workflow) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    }

    const { snapshot, metadata } = publishSnapshot(workflow.metadata, {
      nodes: (workflow.nodes as unknown[]) ?? [],
      edges: (workflow.edges as unknown[]) ?? [],
      triggerConfig: (workflow.triggerConfig as Record<string, unknown>) ?? {},
    });

    const [updated] = await db
      .update(workflows)
      .set({
        metadata,
        status: 'active',
        isActive: true,
        updatedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(eq(workflows.id, id), eq(workflows.tenantId, ctx.tenantId)))
      .returning({ id: workflows.id });
    if (!updated) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    }

    return NextResponse.json({
      data: { workflow_id: id, version: snapshot.version, published_at: snapshot.publishedAt },
    });
  } catch (err) {
    return apiError(err);
  }
});
