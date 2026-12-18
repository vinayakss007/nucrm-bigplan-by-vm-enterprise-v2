/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Approvals inbox endpoint (manager-facing)
 *
 *   GET /api/tenant/approvals?status=pending|approved|rejected|all&entity_type=&limit=&offset=
 *
 * Joins approval_requests with users (requestedBy / approvedBy / rejectedBy)
 * so the inbox UI can render names without a second round trip.
 *
 * Returns:
 *   {
 *     rows: [{ id, entity_type, entity_id, rule_id, status, reason,
 *              requested_at, requested_by_name, requested_by_email,
 *              decided_at, decided_by_name }],
 *     summary: { pending, approved, rejected }
 *   }
 *
 * Admin-only. Tenant-scoped.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { approvalRequests, users } from '@/drizzle/schema/core';
import { workflowExecutions, workflows } from '@/drizzle/schema';
import { eq, and, desc, sql, count, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { apiError } from '@/lib/api-error';
import { withApiRoute } from '@/lib/api/with-api-route';
import { isAiActionPending } from '@/lib/ai/write-guard';

const VALID_STATUSES = new Set(['pending', 'approved', 'rejected', 'all']);

/**
 * #4738: the AI proposal a queue row carries, in the shape the approvals page
 * renders. A staged RBAC PATCH has no such proposal and answers null (its
 * pending body is not exposed to the client).
 */
function aiProposalOf(raw: unknown) {
  if (!isAiActionPending(raw)) return null;
  return {
    action_id: raw.actionId,
    action_kind: raw.actionKind,
    summary: raw.summary,
    payload: raw.edited?.payload ?? raw.payload,
    original_payload: raw.payload,
    base_updated_at: raw.baseUpdatedAt ?? null,
    model: raw.model ?? null,
    input_summary: raw.inputSummary ?? null,
    edited_by: raw.edited?.by ?? null,
    edited_at: raw.edited?.at ?? null,
    edited_reason: raw.edited?.reason ?? null,
    edit_count: Array.isArray(raw.editHistory) ? raw.editHistory.length : 0,
  };
}

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const sp = req.nextUrl.searchParams;
    const status = sp.get('status') ?? 'pending';
    if (!VALID_STATUSES.has(status)) {
      return NextResponse.json({ error: `status must be one of ${[...VALID_STATUSES].join(', ')}` }, { status: 400 });
    }
    const entityType = sp.get('entity_type');
    const limit = Math.min(100, Math.max(1, parseInt(sp.get('limit') ?? '50', 10) || 50));
    const offset = Math.max(0, parseInt(sp.get('offset') ?? '0', 10) || 0);

    // Aliases so we can join the users table three different ways
    const requester = alias(users, 'requester');
    const approver  = alias(users, 'approver');
    const rejecter  = alias(users, 'rejecter');

    const filters = [eq(approvalRequests.tenantId, ctx.tenantId)];
    if (status !== 'all') filters.push(eq(approvalRequests.status, status));
    if (entityType) filters.push(eq(approvalRequests.entityType, entityType.slice(0, 50)));

    const where = and(...filters);

    const [rowsRaw, summaryRaw, totalRow] = await Promise.all([
      db
        .select({
          id: approvalRequests.id,
          entity_type: approvalRequests.entityType,
          entity_id: approvalRequests.entityId,
          rule_id: approvalRequests.ruleId,
          status: approvalRequests.status,
          reason: approvalRequests.reason,
          requested_at: approvalRequests.createdAt,
          decided_at: approvalRequests.updatedAt,
          requested_by_id: approvalRequests.requestedBy,
          approved_by_id: approvalRequests.approvedBy,
          rejected_by_id: approvalRequests.rejectedBy,
          pending_data: approvalRequests.pendingData,
          requested_by_name: requester.fullName,
          requested_by_email: requester.email,
          approver_name: approver.fullName,
          rejecter_name: rejecter.fullName,
        })
        .from(approvalRequests)
        .leftJoin(requester, eq(approvalRequests.requestedBy, requester.id))
        .leftJoin(approver, eq(approvalRequests.approvedBy, approver.id))
        .leftJoin(rejecter, eq(approvalRequests.rejectedBy, rejecter.id))
        .where(where)
        .orderBy(desc(approvalRequests.createdAt))
        .limit(limit)
        .offset(offset),
      db
        .select({
          status: approvalRequests.status,
          n: sql<number>`count(*)::int`,
        })
        .from(approvalRequests)
        .where(eq(approvalRequests.tenantId, ctx.tenantId))
        .groupBy(approvalRequests.status),
      db
        .select({ value: count() })
        .from(approvalRequests)
        .where(where),
    ]);

    const total = Number(totalRow[0]?.value ?? 0);

    const summary: Record<string, number> = { pending: 0, approved: 0, rejected: 0 };
    for (const row of summaryRaw) {
      if (row.status in summary) summary[row.status] = Number(row.n);
    }

    // #4757: a workflow approval names the run as its entity. Resolve the
    // workflow behind those runs so the inbox shows context, not a bare uuid.
    const executionIds = rowsRaw
      .filter(r => r.entity_type === 'workflow_execution')
      .map(r => r.entity_id);
    const workflowNames = new Map<string, string>();
    if (executionIds.length > 0) {
      const executions = await db
        .select({ id: workflowExecutions.id, name: workflows.name })
        .from(workflowExecutions)
        .innerJoin(workflows, eq(workflowExecutions.workflowId, workflows.id))
        .where(and(
          eq(workflowExecutions.tenantId, ctx.tenantId),
          inArray(workflowExecutions.id, executionIds),
        ));
      for (const execution of executions) workflowNames.set(execution.id, execution.name);
    }

    const rows = rowsRaw.map(r => {
      // Drop the raw staged body: only a structured AI proposal is exposed.
      const { pending_data, ...rest } = r;
      return {
        ...rest,
        ai_proposal: aiProposalOf(pending_data),
        decided_by_name: r.status === 'approved' ? r.approver_name : r.status === 'rejected' ? r.rejecter_name : null,
        workflow_name: workflowNames.get(r.entity_id) ?? null,
      };
    });

    return NextResponse.json({
      rows,
      pagination: { limit, offset, total },
      summary,
    });
  } catch (err) {
    return apiError(err);
  }
});
