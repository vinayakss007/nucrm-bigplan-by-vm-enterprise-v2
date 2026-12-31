/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, validateQuery, readJsonBody } from '@/lib/api/validate';
import { createDealSchema, dealQuerySchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm, can } from '@/lib/auth/middleware';
import { withApiRoute } from '@/lib/api/with-api-route';
import { checkLimit, limitsEnforce, planLimitReachedResponse } from '@/lib/usage/middleware';
import { db } from '@/drizzle/db';
import { deals, contacts, companies, users, tenants, plans, activities, dealStages, tasks } from '@/drizzle/schema';
import { eq, and, or, desc, sql, ilike, isNull } from 'drizzle-orm';
import { checkRateLimit } from '@/lib/rate-limit';
import { fireWebhooks } from '@/lib/webhooks';
import { resolveAssignee } from '@/lib/assignment-resolver';
import { logError } from '@/lib/errors-server';
import { createNotification } from '@/lib/notifications';
import { cache } from '@/lib/cache';
import { archiveFilter } from '@/lib/api/deals-archive-filter';
import { escapeLike } from '@/lib/api/sanitize-like';
import { resolveDealStage, stageFailureMessage } from '@/lib/deals/resolve-stage';
import { enforceFieldRead, enforceFieldWrite, attachStrippedFields } from '@/lib/rbac/enforce';
import { getRecordGrantCondition } from '@/lib/rbac/record-scope';
import { stageDealCreateResponse } from '@/lib/rbac/approval-producer';
import { syncCalculatedFields } from '@/lib/formula/sync';

// #1615: withApiRoute pins ONE connection for the whole handler body so the
// auth check's setTenantContext() and every db query below (count + list) share
// it and RLS stays enforced on the pinned connection. No-op under PgBouncer.
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { searchParams } = new URL(request.url);
    const query = validateQuery(dealQuerySchema, {
      offset: searchParams.get('offset') ?? undefined,
      limit: searchParams.get('limit') ?? undefined,
      stage_id: searchParams.get('stage_id') ?? searchParams.get('stage') ?? undefined,
      pipeline_id: searchParams.get('pipeline_id') ?? undefined,
      q: searchParams.get('q') ?? undefined,
      archived: searchParams.get('archived') ?? undefined,
    });
    if (query instanceof NextResponse) return query;
    const { offset, limit, stage_id, stage: _stage, pipeline_id, q, archived } = query.data;

    const filters = [
      eq(deals.tenantId, ctx.tenantId),
      isNull(deals.deletedAt),
    ];

    // Hide archived deals by default, matching how contacts filter isArchived.
    // See lib/api/deals-archive-filter.ts for why this is a metadata flag.
    const archiveWhere = archiveFilter(archived);
    if (archiveWhere) filters.push(archiveWhere);

    if (!can(ctx, 'deals.view_all')) {
      // #2597 A2: ownership is the default scope; a per-record grant from
      // record_permissions is the explicit exception. Without this, a saved
      // grant was invisible to every list response.
      const ownerScope = or(eq(deals.assignedTo, ctx.userId), eq(deals.createdBy, ctx.userId))!;
      const grantScope = await getRecordGrantCondition(ctx, 'deals', deals.id);
      filters.push(grantScope ? or(ownerScope, grantScope)! : ownerScope);
    }

    if (stage_id) filters.push(eq(deals.stageId, stage_id));
    if (pipeline_id) filters.push(eq(deals.pipelineId, pipeline_id));
    if (q) filters.push(ilike(deals.title, `%${escapeLike(q)}%`));

    // Perf: count + page fetch in parallel (was 2 serial WAN round-trips).
    const [countResult, rawData] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` })
        .from(deals)
        .where(and(...filters)).then((r) => r[0]),
      db.select({
        id: deals.id,
        title: deals.title,
        amount: deals.amount,
        stageId: deals.stageId,
        closeDate: deals.closeDate,
        contactId: deals.contactId,
        assignedTo: deals.assignedTo,
        createdBy: deals.createdBy,
        createdAt: deals.createdAt,
        updatedAt: deals.updatedAt,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        companyName: companies.name,
        assignedName: users.fullName,
        stageName: dealStages.name,
        stageOrder: dealStages.order,
      })
      .from(deals)
      .leftJoin(contacts, eq(contacts.id, deals.contactId))
      .leftJoin(companies, eq(companies.id, deals.companyId))
      .leftJoin(dealStages, eq(dealStages.id, deals.stageId))
      .leftJoin(users, eq(users.id, deals.assignedTo))
      .where(and(...filters))
      .orderBy(desc(deals.createdAt))
      .limit(limit)
      .offset(offset),
    ]);

    // #2597 A1: field_permissions rows were configurable but never enforced.
    // Project the response through the role's read restrictions (alias-proof:
    // hiding `amount` also clears the `value` copy above).
    const data = await enforceFieldRead(ctx, 'deals', rawData.map(d => ({
      id: d.id,
      title: d.title,
      value: d.amount,
      amount: d.amount,
      stage_id: d.stageId,
      stage: d.stageName,
      stage_name: d.stageName,
      stage_order: d.stageOrder,
      close_date: d.closeDate,
      contact_id: d.contactId,
      assigned_to: d.assignedTo,
      created_by: d.createdBy,
      created_at: d.createdAt,
      updated_at: d.updatedAt,
      first_name: d.firstName,
      last_name: d.lastName,
      company_name: d.companyName,
      assigned_name: d.assignedName,
    })));

    const response = { data, total: countResult?.count ?? 0 };
    return NextResponse.json(response);
  
  } catch (err) {
    await logError({ error: err, context: 'tenant/deals GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    
    const deny = requirePerm(ctx, 'deals.create');
    if (deny) return deny;

    const limited = await checkRateLimit(request, { action: 'deals_create', max: 100, windowMinutes: 60 });
    if (limited) return limited;

    const rawBody = await readJsonBody(request);
    // #2597 A1: drop body keys the role may not write (pinned: STRIP, not 403)
    // before they reach the column map. `read`-level fields block the write too.
    const { body, stripped } = await enforceFieldWrite(ctx, 'deals', rawBody);
    const validated = validateBody(createDealSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Resolve stage_id — supports stage_id (UUID), stage (name), and stage_name
    // (frontend field). The shared resolver validates the stage belongs to the
    // tenant (and to pipeline_id when supplied), escapes LIKE metacharacters,
    // and reports ambiguity instead of silently picking the wrong stage. (#658)
    const stageResult = await resolveDealStage(db, {
      stageId: v.stage_id,
      stageName: v.stage ?? v.stage_name,
      pipelineId: v.pipeline_id,
      tenantId: ctx.tenantId,
    });
    if (!stageResult.ok) {
      return NextResponse.json({ error: stageFailureMessage(stageResult) }, { status: 400 });
    }
    const stageId = stageResult.stageId;
    // Keep the deal's pipeline consistent with its stage: when the caller did
    // not send pipeline_id, adopt the resolved stage's pipeline instead of
    // storing NULL (which previously left stage/pipeline inconsistent).
    const pipelineId = v.pipeline_id || stageResult.pipelineId;

    const amount = v.amount ?? v.value ?? 0;

    // Plan limit check (records a violation + alerts owner; only blocks when USAGE_LIMITS=on)
    const overLimit = await checkLimit(ctx, 'deals');
    if (overLimit) return overLimit;

    // #2597 POST staging: a rule-matched create is held for approval instead of
    // being written now. The resolved stage and amount are what the rule sees.
    const staged = await stageDealCreateResponse(
      ctx,
      { ...v, amount, stage_id: stageId, pipeline_id: pipelineId },
      { ...v, amount, stage_id: stageId, pipeline_id: pipelineId },
    );
    if (staged) return staged;

    // #3409: the pre-flight checkLimit above records the violation and alerts the
    // owner, but cannot prevent two concurrent requests from seeing "1 slot
    // left" and both committing. Here the tenant row is locked FOR UPDATE and the
    // quota decision is priced against the locked counter inside the write
    // transaction; if that ceiling is hit we return the exact 402 checkLimit
    // would have returned, and write nothing.
    const outcome = await db.transaction(async (tx) => {
      if (limitsEnforce(ctx)) {
        const [locked] = await tx
          .select({ currentDeals: tenants.currentDeals, maxDeals: plans.maxDeals })
          .from(tenants)
          .innerJoin(plans, eq(plans.id, tenants.planId))
          .where(eq(tenants.id, ctx.tenantId))
          .limit(1)
          .for('update');

        const projected = (locked?.currentDeals ?? 0) + 1;
        if (locked?.maxDeals != null && projected > locked.maxDeals) {
          return { admitted: false as const, limit: locked.maxDeals, actual: projected };
        }
      }

      const [d] = await tx.insert(deals)
        .values({
          tenantId: ctx.tenantId,
          createdBy: ctx.userId,
          title: v.title,
          amount: amount.toString(),
          stageId,
          pipelineId,
          closeDate: v.close_date ? new Date(v.close_date) : null,
          contactId: v.contact_id || null,
          companyId: v.company_id || null,
          assignedTo: v.assigned_to || ctx.userId,
          metadata: { ...(v.metadata || {}), description: v.description || undefined },
          customFields: v.custom_fields ?? {},
        })
        .returning();

      if (!d) throw new Error('Failed to create deal');

      // #4761: assignment rules were only consulted for leads. When the caller
      // did not pick an owner, resolve one with the same engine inside this
      // transaction (the round-robin cursor and audit log commit with the deal).
      if (!v.assigned_to) {
        const resolved = await resolveAssignee(tx, {
          tenantId: ctx.tenantId,
          entityType: 'deal',
          entityId: d.id,
          context: { location: null, skills: null },
        });
        if (resolved && resolved.assignedTo !== d.assignedTo) {
          await tx.update(deals).set({ assignedTo: resolved.assignedTo }).where(eq(deals.id, d.id));
          d.assignedTo = resolved.assignedTo;
        }
      }

      await tx.update(tenants)
        .set({ currentDeals: sql`COALESCE(${tenants.currentDeals}, 0) + 1` })
        .where(eq(tenants.id, ctx.tenantId));

      // Activity log
      await tx.insert(activities)
        .values({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          entityType: 'deal',
          entityId: d.id,
          dealId: d.id,
          contactId: v.contact_id || null,
          eventType: 'deal_update',
          action: 'create',
          description: `Created deal "${d.title}" with amount ${amount}`,
        });

      // Auto-create follow-up task (due in 2 days)
      const dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + 2);
      await tx.insert(tasks)
        .values({
          tenantId: ctx.tenantId,
          title: `Follow up on "${d.title}"`,
          description: 'Auto-created follow-up task for new deal',
          priority: 'medium',
          status: 'pending',
          dueDate,
          dealId: d.id,
          contactId: v.contact_id || null,
          assignedTo: d.assignedTo ?? ctx.userId,
          createdBy: ctx.userId,
        });

      return { admitted: true as const, deal: d };
    });

    if (!outcome.admitted) {
      return planLimitReachedResponse('deals', outcome.limit, outcome.actual);
    }
    const deal = outcome.deal;

    // #4760: recompute calculated custom fields from the created deal.
    if (deal) await syncCalculatedFields(ctx.tenantId, 'deal', deal.id, deal);

    if (deal.assignedTo && deal.assignedTo !== ctx.userId) {
      createNotification({
        userId: deal.assignedTo,
        tenantId: ctx.tenantId,
        type: 'deal_assigned',
        title: `Deal assigned: ${deal.title}`,
        body: `Amount: ${amount}`,
        entity_type: 'deal',
        entity_id: deal.id,
        link: `/tenant/deals/${deal.id}`,
      }).catch((err) => logError({ error: err, context: 'tenant/deals async side-effect' }));
    }

    fireWebhooks(ctx.tenantId, 'deal.created', { id: deal.id, title: deal.title, amount }).catch((err) => logError({ error: err, context: 'tenant/deals fireWebhooks deal.created' }));

    try {
      const { scheduleAutomations } = await import('@/lib/automation/schedule');
      scheduleAutomations({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        event: 'deal.created',
        data: { ...deal, id: deal.id },
      }).catch(err => { void logError({ error: err, context: 'tenant/deals POST deal.created automation' }); });
    } catch (e) {
      await logError({ error: e, context: 'tenant/deals POST automation import' });
    }

    // Awaited: a dropped invalidation serves stale deal lists until TTL.
    // Failures are logged (not thrown) so a Redis blip never 500s the write.
    await cache.delByPattern(`tenant:${ctx.tenantId}:deals:*`).catch((e: unknown) =>
      logError({ error: e as Error, context: 'tenant/deals POST cache invalidate' })
    );
    const createdRow = { id: deal.id, title: deal.title, amount: (deal.amount ?? '0').toString(), stage_id: deal.stageId, pipeline_id: deal.pipelineId, close_date: deal.closeDate ? deal.closeDate.toISOString() : null, contact_id: deal.contactId, company_id: deal.companyId, assigned_to: deal.assignedTo, status: (deal.metadata as Record<string, unknown>)?.status as string | undefined, created_at: (deal.createdAt ?? new Date()).toISOString(), updated_at: deal.updatedAt?.toISOString(), user_id: deal.createdBy };
    const [projected] = await enforceFieldRead(ctx, 'deals', [createdRow]);
    return attachStrippedFields(NextResponse.json({ data: projected }, { status: 201 }), stripped);
  
  } catch (err) {
    await logError({ error: err, context: 'tenant/deals POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
