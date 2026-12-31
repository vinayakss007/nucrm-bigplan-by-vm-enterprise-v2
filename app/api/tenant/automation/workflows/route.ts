/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requireModule, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { automationWorkflows } from '@/drizzle/schema';
import { eq, sql } from 'drizzle-orm';
import { getAllWorkflows } from '@/lib/automation/workflows';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { automationWorkflowToggleBodySchema } from '@/lib/api/schemas/rest-2';
import { withApiRoute } from '@/lib/api/with-api-route';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'automations.view');
    if (deny) return deny;

    const modErr = await requireModule(ctx, 'automation-basic');
    if (modErr) return modErr;

    // Get all prebuilt workflows
    const allWorkflows = getAllWorkflows();

    // Get tenant's enabled workflows
    const tenantWorkflows = await db.select({
      workflowId: automationWorkflows.workflowId,
      enabled: automationWorkflows.enabled,
      config: automationWorkflows.config
    })
    .from(automationWorkflows)
    .where(eq(automationWorkflows.tenantId, ctx.tenantId));

    // Merge with prebuilt definitions
    const workflows = allWorkflows.map(workflow => {
      const tenant = tenantWorkflows.find(t => t.workflowId === workflow.id);
      return {
        ...workflow,
        enabled: tenant?.enabled || false,
        config: tenant?.config || {},
        last_run_at: null,
        run_count: 0
      };
    });

    return NextResponse.json({ data: workflows });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
  const limited = await rateLimitMutating(request, 'workflows', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'automations.manage');
    if (deny) return deny;

    const modErr = await requireModule(ctx, 'automation-basic');
    if (modErr) return modErr;

    const parsed = validateBody(automationWorkflowToggleBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { workflow_id, enabled, config } = parsed.data;

    // Get workflow definition
    const workflow = getAllWorkflows().find(w => w.id === workflow_id);
    if (!workflow) {
      return NextResponse.json({ error: 'Workflow not found' }, { status: 404 });
    }

    // Upsert tenant workflow
    await db.insert(automationWorkflows)
      .values({
        tenantId: ctx.tenantId,
        workflowId: workflow_id,
        name: workflow.name,
        description: workflow.description,
        enabled: enabled,
        config: config || {},
      })
      .onConflictDoUpdate({
        target: [automationWorkflows.tenantId, automationWorkflows.workflowId],
        targetWhere: sql`${automationWorkflows.deletedAt} IS NULL`,
        set: {
          enabled: enabled,
          config: config || {},
          updatedAt: new Date(),
        }
      });

    return NextResponse.json({ ok: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});
