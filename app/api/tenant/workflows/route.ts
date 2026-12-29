/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createWorkflowSchema } from '@/lib/api/schemas';
import { requireAuth, can } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { workflows, workflowActions } from '@/drizzle/schema';
import { eq, and, sql, desc, isNull } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { unknownNodeKinds } from '@/lib/automation/workflow-node-shape';
import { apiFail } from '@/lib/api/api-envelope';
import {
  WORKFLOW_STATUSES,
  isWorkflowStatus,
  resolveWorkflowLifecycle,
} from '@/lib/automation/workflow-lifecycle';
import {
  flowRecipeActionRows,
  flowRecipeWorkflowInput,
  getFlowRecipe,
} from '@/lib/automation/flow-recipes';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';

/**
 * GET /api/tenant/workflows
 * List all workflows
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!can(ctx, 'automations.view')) {
      return NextResponse.json({ error: 'Permission denied' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') || 'all';

    const filters = [
      eq(workflows.tenantId, ctx.tenantId),
      isNull(workflows.deletedAt)
    ];

    if (status !== 'all') {
      filters.push(eq(workflows.status, status));
    }

    const data = await db.query.workflows.findMany({
        limit: 200,
      where: and(...filters),
      orderBy: [desc(workflows.createdAt)],
      extras: {
        executions_30d: sql<number>`(SELECT count(*) FROM workflow_executions WHERE workflow_id = workflows.id AND started_at > now() - interval '30 days')`.as('executions_30d')
      }
    });

    return NextResponse.json({
      data: stripTenantIdMany(data),
    });
 
 
  } catch (error) {
    void logError({ error, context: 'tenant/workflows GET' });
    return apiError(error);
  }
});

/**
 * POST /api/tenant/workflows
 * Create new workflow
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'workflows', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!can(ctx, 'automations.manage')) {
      return NextResponse.json({ error: 'Permission denied' }, { status: 403 });
    }

    const rawBody = await readJsonBody(request);
    // #4625: a recipe installs a ready-made draft graph through this same
    // route instead of a second creation path. The request wins over the
    // recipe for every field it supplies (the builder's picker sends only
    // `{ recipe }`, so the recipe fills name/trigger/nodes/edges).
    const recipeId = typeof rawBody?.recipe === 'string' ? rawBody.recipe : undefined;
    const recipe = recipeId ? getFlowRecipe(recipeId) : undefined;
    if (recipeId !== undefined && !recipe) {
      return NextResponse.json(
        apiFail('VALIDATION_ERROR', `Unknown workflow recipe: ${recipeId}`),
        { status: 400 },
      );
    }
    const validated = validateBody(
      createWorkflowSchema,
      recipe ? { ...flowRecipeWorkflowInput(recipe), ...rawBody } : rawBody,
    );
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const {
      name,
      description,
      trigger_type,
      trigger_config = {},
      nodes = [],
      // #4749: the schema has always accepted `edges`, but this route dropped
      // them, so a workflow created over the API could only ever run its
      // trigger. Persist the canvas wiring in the same insert as `nodes`.
      edges = [],
      // #4825: no schema default, so an omitted value stays undefined.
      is_active,
    } = v;
    const actions: {
      action_type?: string;
      action_config?: Record<string, unknown>;
      condition_config?: Record<string, unknown>;
    }[] = rawBody.actions || (recipe ? flowRecipeActionRows(recipe) : []);

    // #4825: `status` is not in createWorkflowSchema, so it is read from the
    // raw body. `is_active` comes from the validated data (no zod default), so
    // an omitted value cannot silently activate every new workflow.
    const status = rawBody?.status;
    if (status !== undefined && !isWorkflowStatus(status)) {
      return NextResponse.json(
        apiFail('VALIDATION_ERROR', `status must be one of: ${WORKFLOW_STATUSES.join(', ')}`),
        { status: 400 },
      );
    }
    const lifecycle = resolveWorkflowLifecycle({
      status,
      isActive: is_active,
      // A brand-new workflow that is not active is a draft, not a paused one.
      inactiveStatus: 'draft',
    });

    const badNodes = unknownNodeKinds(nodes);
    if (badNodes.length > 0) {
      return NextResponse.json(apiFail('VALIDATION_ERROR', `Unsupported workflow node(s): ${badNodes.join('; ')}`), { status: 400 });
    }

    if (lifecycle?.status === 'active') {
      if (nodes.length === 0) {
        return NextResponse.json(apiFail('VALIDATION_ERROR', 'Cannot activate workflow without nodes'), { status: 400 });
      }
      if (actions.length === 0) {
        return NextResponse.json(apiFail('VALIDATION_ERROR', 'Cannot activate workflow without at least one action'), { status: 400 });
      }
    }

    if (!name || !name.trim()) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 });
    }

    if (!trigger_type) {
      return NextResponse.json({ error: 'trigger_type is required' }, { status: 400 });
    }

    const result = await db.transaction(async (tx) => {
      // 1. Create workflow
      const [newWorkflow] = await tx.insert(workflows).values({
        tenantId: ctx.tenantId,
        name: name.trim(),
        description: description || null,
        triggerType: trigger_type,
        triggerConfig: trigger_config,
        // #4825: status and is_active are one lifecycle, written together.
        status: lifecycle?.status ?? 'draft',
        isActive: lifecycle?.isActive ?? false,
        nodes: nodes,
        edges: edges,
        createdBy: ctx.userId,
      })      .returning();

      if (!newWorkflow) throw new Error('Failed to create workflow');

      // 2. Create actions if provided
      if (actions.length > 0) {
 
 
        const actionValues = actions.map((action, index) => ({
          workflowId: newWorkflow.id,
          tenantId: ctx.tenantId,
          orderIndex: index + 1,
          actionType: action.action_type || 'email',
          config: action.action_config || {},
          conditionConfig: action.condition_config || {},
        }));

        await tx.insert(workflowActions).values(actionValues);
      }

      return newWorkflow;
    });

    return NextResponse.json({
      ok: true,
      data: stripTenantId(result),
    }, { status: 201 });
 
 
  } catch (error) {
    void logError({ error, context: 'tenant/workflows POST' });
    return apiError(error);
  }
});
