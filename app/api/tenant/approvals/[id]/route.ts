/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Approve or reject a pending approval request
 *
 *   PATCH /api/tenant/approvals/[id]
 *   body: { action: 'approve' | 'reject', reason?: string }
 *
 * Admin-only. Tenant-scoped — the engine looks up by request id but we
 * verify the row belongs to the calling tenant before invoking the
 * shared engine helpers (which already log activities + audit).
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { approvalRequests } from '@/drizzle/schema/core';
import { eq, and } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { logAudit } from '@/lib/audit';
import { logError } from '@/lib/errors-server';
import { approveRequest, rejectRequest, type ApprovalStep } from '@/lib/rbac/approval-workflows';
import { applyApprovedChange } from '@/lib/rbac/approval-producer';
import { notifyApprovers, notifyRequester } from '@/lib/rbac/approval-notify';
import { resumeWaitingWorkflow } from '@/lib/automation/workflow-executor';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody } from '@/lib/api/validate';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';

interface PatchBody {
  action?: 'approve' | 'reject' | 'edit';
  reason?: string;
  /** #4738: corrected AI proposal payload, stored for the approval to replay. */
  payload?: Record<string, unknown>;
}

export const PATCH = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'deals', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const { id } = await params;
    if (!id) return NextResponse.json(apiFail('BAD_REQUEST', 'request id required'), { status: 400 });

    let body: PatchBody;
    try { body = await readJsonBody(req) as PatchBody; } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
    const action = body.action;
    if (action !== 'approve' && action !== 'reject' && action !== 'edit') {
      return NextResponse.json(apiFail('BAD_REQUEST', "action must be 'approve', 'reject' or 'edit'"), { status: 400 });
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : '';
    if (action === 'reject' && !reason) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'reason is required when rejecting'), { status: 400 });
    }

    // Tenant-scope check before delegating to the engine
    const existing = await db.query.approvalRequests.findFirst({
      where: and(
        eq(approvalRequests.id, id),
        eq(approvalRequests.tenantId, ctx.tenantId),
      ),
    });
    if (!existing) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Approval request not found'), { status: 404 });
    }
    if (existing.status !== 'pending') {
      return NextResponse.json(apiFail('CONFLICT', `Approval request is already ${existing.status} — cannot ${action}`), { status: 409 });
    }

    const expectedUpdatedAt: string | Date | null | undefined = (body as Record<string, unknown>).expectedUpdatedAt as string | Date | null ?? (body as Record<string, unknown>)._updated_at as string | Date | null ?? existing.updatedAt;
    const guard = await concurrencyGuard(db, approvalRequests, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    // #4738: a person correcting an AI proposal stores the correction on the
    // request; approving later replays the corrected payload, and the history
    // is the training signal the issue asks for.
    if (action === 'edit') {
      const pending = (existing.pendingData ?? null) as Record<string, unknown> | null;
      if (!pending || pending['kind'] !== 'ai_action') {
        return NextResponse.json(apiFail('VALIDATION_ERROR', 'Only AI proposals can be edited'), { status: 400 });
      }
      const payload = body.payload;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return NextResponse.json(apiFail('VALIDATION_ERROR', 'payload must be an object'), { status: 400 });
      }
      const entry = {
        payload,
        by: ctx.userId,
        at: new Date().toISOString(),
        ...(reason ? { reason } : {}),
      };
      const history = Array.isArray(pending['editHistory']) ? pending['editHistory'].slice(-19) : [];
      const [edited] = await db.update(approvalRequests)
        .set({
          pendingData: { ...pending, edited: entry, editHistory: [...history, entry] },
          updatedAt: new Date(),
        })
        .where(and(
          eq(approvalRequests.id, id),
          eq(approvalRequests.tenantId, ctx.tenantId),
          eq(approvalRequests.status, 'pending'),
        ))
        .returning({ id: approvalRequests.id });
      if (!edited) {
        return NextResponse.json(apiFail('CONFLICT', 'Approval request is no longer pending'), { status: 409 });
      }
      await logAudit({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        action: 'approval_proposal_edited',
        entityType: 'approval_request',
        entityId: id,
        newData: { reason, payload },
      });
      return NextResponse.json({ ok: true, id, edited: true });
    }

    let result;
    let applied: { applied: boolean; reason?: string } | undefined;
    if (action === 'approve') {
      result = await approveRequest(id, ctx.userId);
      if (result?.status === 'approved') applied = await applyApprovedChange(result, ctx.userId);
    } else {
      result = await rejectRequest(id, ctx.userId, reason);
    }

    if (!result) {
      return NextResponse.json(apiFail('INTERNAL_ERROR', 'Failed to update approval request'), { status: 500 });
    }

    // #4757: a workflow approval step suspends its run, and this decision is
    // what wakes it. An intermediate chain step leaves the request pending and
    // the run keeps waiting. A resume failure must not undo the decision: the
    // resume sweep retries it from the persisted state every five minutes.
    let resumed: string | undefined;
    if (existing.entityType === 'workflow_execution' && result.status !== 'pending') {
      try {
        resumed = await resumeWaitingWorkflow(existing.entityId);
      } catch (err) {
        void logError({ error: err, context: 'tenant/approvals PATCH resume workflow' });
      }
    }

    // Tell the next approver (an intermediate chain step) or the requester (a final decision).
    // After the decision committed; best-effort, never fails the response.
    if (result.status === 'pending') {
      const steps = Array.isArray(result.steps) ? (result.steps as ApprovalStep[]) : [];
      const next = steps.find((s) => s.order === result.currentStep);
      // Awaited: run concurrently with logAudit below on the request's pinned
      // connection they aborted each other (lost audit entry + notification).
      if (next?.approverRole) await notifyApprovers({ tenantId: ctx.tenantId, requestId: id, entityType: existing.entityType, role: next.approverRole, requestedBy: existing.requestedBy });
    } else {
      await notifyRequester({ tenantId: ctx.tenantId, requestId: id, entityType: existing.entityType, requestedBy: existing.requestedBy, outcome: result.status === 'rejected' ? 'rejected' : 'approved', reason, applied });
    }

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: action === 'approve' ? 'approval_approved' : 'approval_rejected',
      entityType: 'approval_request',
      entityId: id,
      newData: { reason, target_entity_type: existing.entityType, target_entity_id: existing.entityId },
    });

    return NextResponse.json({
      ok: true,
      id,
      // An intermediate chain step leaves the request pending; saying 'approved' there was wrong.
      status: result.status,
      reason: action === 'reject' ? reason : null,
      ...(applied ? { applied } : {}),
      ...(resumed ? { workflow_resume: resumed } : {}),
    });
  } catch (err) {
    return apiError(err);
  }
});
