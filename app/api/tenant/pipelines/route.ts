/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createPipelineSchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { pipelines, dealStages, deals } from '@/drizzle/schema';
import { eq, asc, desc, sql, inArray } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const pipelineList = await db.select({
      id: pipelines.id,
      name: pipelines.name,
      description: pipelines.description,
      isDefault: pipelines.isDefault,
      createdAt: pipelines.createdAt,
      dealCount: sql<number>`(SELECT count(*)::int FROM ${deals} WHERE ${deals.pipelineId} = ${pipelines.id} AND ${deals.deletedAt} IS NULL)`
    })
    .from(pipelines)
    .where(eq(pipelines.tenantId, ctx.tenantId))
    .orderBy(desc(pipelines.isDefault), asc(pipelines.createdAt));

    // Get stages for all pipelines in a single query
    const pipelineIds = pipelineList.map(p => p.id);
    const allStages = pipelineIds.length > 0
      ? await db.query.dealStages.findMany({
          limit: 200,
          where: inArray(dealStages.pipelineId, pipelineIds),
          orderBy: [asc(dealStages.order)]
        })
      : [];

    const stagesByPipelineId = new Map<string, typeof allStages>();
    for (const stage of allStages) {
      const list = stagesByPipelineId.get(stage.pipelineId);
      if (list) list.push(stage);
      else stagesByPipelineId.set(stage.pipelineId, [stage]);
    }

    // #5061: the stage rows are full-row reads; the tenant key never leaves the API.
    const safeStage = (stage: Record<string, unknown>) => {
      const { tenantId: _tenantId, ...safe } = stage;
      return safe;
    };
    const pipelinesWithStages = pipelineList.map(pipeline => ({
      ...pipeline,
      stages: (stagesByPipelineId.get(pipeline.id) ?? []).map(safeStage)
    }));

    return NextResponse.json({ data: pipelinesWithStages });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await rateLimitMutating(req, 'pipelines', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const body = await readJsonBody(req);
    const validated = validateBody(createPipelineSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const name = v.name;
    const stages = body.stages;

    const defaultStages = [
      { name: 'Lead',        order: 0 },
      { name: 'Qualified',   order: 1 },
      { name: 'Proposal',    order: 2 },
      { name: 'Negotiation', order: 3 },
      { name: 'Won',         order: 4 },
      { name: 'Lost',        order: 5 },
    ];

    const result = await db.transaction(async (tx) => {
      const [newPipeline] = await tx.insert(pipelines)
        .values({
          tenantId: ctx.tenantId,
          name: name.trim(),
          isDefault: false
        })
        .returning();

      if (!newPipeline) throw new Error('Failed to create pipeline');

      const stagesToCreate = (stages || defaultStages).map((s: Record<string, unknown>, idx: number) => ({
        tenantId: ctx.tenantId,
        pipelineId: newPipeline.id,
        name: s.name || s.label || s.id,
        order: s.order ?? idx
      }));

      const createdStages = await tx.insert(dealStages)
        .values(stagesToCreate)
        .returning();

      return { ...newPipeline, stages: createdStages };
    });

    // #5061: strip the tenant key from the created pipeline and its stages.
    const { tenantId: _ptid, ...safePipeline } = result as typeof result & { tenantId?: string };
    const safeStages = result.stages.map((stage) => {
      const { tenantId: _stid, ...safe } = stage as typeof stage & { tenantId?: string };
      return safe;
    });
    return NextResponse.json({ data: { ...safePipeline, stages: safeStages } }, { status: 201 });
 
 
  } catch (err) {
    return apiError(err);
  }
});
