/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { approveRequest, rejectRequest } from '@/lib/rbac/approval-workflows';
import { applyApprovedChange } from '@/lib/rbac/approval-producer';
import { releaseWorkflowApprovalDecision } from '@/lib/automation/workflow-approval';
import { db } from '@/drizzle/db';
import { approvalRequests } from '@/drizzle/schema/core';
import { eq, and, desc } from 'drizzle-orm';
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';

const approvalActionSchema = z.object({
  request_id: uuidIdSchema,
  action: z.enum(['approve', 'reject']),
  reason: z.string().max(1000).optional(),
});

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status') || 'pending';
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });

    const results = await db.select()
      .from(approvalRequests)
      .where(and(
        eq(approvalRequests.tenantId, ctx.tenantId),
        eq(approvalRequests.status, status)
      ))
      .orderBy(desc(approvalRequests.createdAt))
      .limit(limit)
      .offset(offset);

    return NextResponse.json({ data: results });
  } catch (err: unknown) { return apiError(err); }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'permissions', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const body = await readJsonBody(req);
    const validated = validateBody(approvalActionSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    let result;
    let applied: { applied: boolean; reason?: string } | undefined;
    if (v.action === 'approve') {
      result = await approveRequest(v.request_id, ctx.userId);
      // #2597 A3: the FINAL step is what flips status to approved; only then
      // may the staged mutation be replayed.
      if (result?.status === 'approved') applied = await applyApprovedChange(result, ctx.userId);
    } else {
      result = await rejectRequest(v.request_id, ctx.userId, v.reason || 'No reason provided');
    }

    if (!result) {
      return NextResponse.json(
        { error: 'Approval request not found or already processed' },
        { status: 404 }
      );
    }

    // #4757: a workflow approval releases its suspended run along the decided edge.
    await releaseWorkflowApprovalDecision(result, ctx.userId);

    return NextResponse.json({ data: result, ...(applied ? { applied } : {}) });
  } catch (err: unknown) { return apiError(err); }
});
