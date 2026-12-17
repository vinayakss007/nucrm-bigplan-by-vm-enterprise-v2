/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { triggerWorkflowSchema } from '@/lib/api/schemas';
import { requireAuth, can } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { workflows } from '@/drizzle/schema';
import { eq, and } from 'drizzle-orm';
import { executeWorkflow } from '@/lib/automation/workflow-executor';
import { withApiRoute } from '@/lib/api/with-api-route';

/**
 * POST /api/tenant/workflows/[id]/run
 * Manually trigger a workflow execution
 */
export const POST = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'workflows', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!can(ctx, 'automations.manage')) {
      return NextResponse.json({ error: 'Permission denied' }, { status: 403 });
    }
    const { id } = await params;

    // Verify workflow belongs to tenant
    const workflow = await db.query.workflows.findFirst({
      where: and(eq(workflows.id, id), eq(workflows.tenantId, ctx.tenantId)),
      columns: { id: true, name: true, status: true }
    });

    if (!workflow) {
      return NextResponse.json({ error: 'Workflow not found' }, { status: 404 });
    }

    const rawBody = await readJsonBody(request);
    const validated = validateBody(triggerWorkflowSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Execute workflow using the new engine
    const executionId = await executeWorkflow({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      workflowId: id,
      contactId: v.trigger_entity_type === 'contact' ? v.trigger_entity_id : undefined,
      dealId: v.trigger_entity_type === 'deal' ? v.trigger_entity_id : undefined,
      dryRun: v.dry_run === true,
      // #4758: Run/Test execute the draft on screen, not the published snapshot.
      useDraft: true,
      inputData: {
        trigger_type: v.trigger_entity_type,
        trigger_entity_id: v.trigger_entity_id,
      },
    });

    return NextResponse.json({
      ok: true,
      execution_id: executionId,
      message: 'Workflow execution completed',
    });
  } catch (err: unknown) {
    void logError({ error: err, context: 'tenant/workflows/[id]/run POST' });
    return apiError(err);
  }
});
