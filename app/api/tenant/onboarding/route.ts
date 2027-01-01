/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { onboardingStepSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { onboardingProgress, pipelines, dealStages, deals, contacts, integrations, tenantMembers, users } from '@/drizzle/schema';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { installTemplateModules } from '@/lib/modules/auto-install';
import { resolveTemplate } from '@/lib/templates/resolve';
import { applyTemplate } from '@/lib/templates/apply-template';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { clientErrorFromDbCode } from '@/lib/api/db-client-error';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { apiFail } from '@/lib/api/api-envelope';
import { buildGettingStartedState } from '@/lib/onboarding/getting-started';
import {
  defaultPipelineHasDeals,
  lockOnboardingProvision,
  OnboardingPipelineInUseError,
  ONBOARDING_PIPELINE_IN_USE,
  ONBOARDING_PIPELINE_IN_USE_MESSAGE,
} from '@/lib/onboarding/provision-guard';

/** Integration types that count as "a mailbox is connected" for the checklist. */
const MAILBOX_INTEGRATION_TYPES = ['google', 'outlook', 'smtp', 'email', 'brevo', 'resend', 'sendgrid', 'mailgun'];

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const progress = await db.select()
      .from(onboardingProgress)
      .where(and(
        eq(onboardingProgress.tenantId, ctx.tenantId),
        eq(onboardingProgress.userId, ctx.userId)
      ));

    const stepsDone = progress.filter(p => p.isCompleted).map(p => p.stepName);
    const isCompleted = stepsDone.includes('onboarding_complete') || stepsDone.includes('completed') || progress.some(p => p.stepName === 'all' && p.isCompleted);

    // Facts the checklist proves from real workspace data (#4711). A step is
    // done when one of these says so, or when the user recorded it explicitly.
    const [contactCount] = await db.select({ n: sql<number>`count(*)::int` })
      .from(contacts)
      .where(and(eq(contacts.tenantId, ctx.tenantId), isNull(contacts.deletedAt)));
    const [dealCount] = await db.select({ n: sql<number>`count(*)::int` })
      .from(deals)
      .where(and(eq(deals.tenantId, ctx.tenantId), isNull(deals.deletedAt)));
    const [memberCount] = await db.select({ n: sql<number>`count(*)::int` })
      .from(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, ctx.tenantId), eq(tenantMembers.status, 'active')));
    const mailbox = await db.query.integrations.findFirst({
      where: and(
        eq(integrations.tenantId, ctx.tenantId),
        eq(integrations.isActive, true),
        inArray(integrations.type, MAILBOX_INTEGRATION_TYPES),
      ),
      columns: { id: true },
    });
    const [me] = await db.select({ fullName: users.fullName })
      .from(users)
      .where(eq(users.id, ctx.userId))
      .limit(1);

    const gettingStarted = buildGettingStartedState({
      profileComplete: Boolean(me?.fullName?.trim()),
      contacts: contactCount?.n ?? 0,
      deals: dealCount?.n ?? 0,
      mailboxConnected: Boolean(mailbox),
      teammates: memberCount?.n ?? 0,
    }, new Set(stepsDone));

    return NextResponse.json({ 
      steps_done: stepsDone, 
      completed: isCompleted,
      getting_started: gettingStarted,
    });
  } catch (err) {
    void logError({ error: err, context: 'onboarding GET' });
    // A refused progress read is a failure, not "nothing done yet": the card
    // must say so instead of rendering an empty checklist (#4711).
    return NextResponse.json(
      apiFail('ONBOARDING_PROGRESS_FAILED', 'Failed to load onboarding progress'),
      { status: 500 },
    );
  }
});

const provisionSchema = z.object({
  templateId: z.string().min(1),
  modules: z.array(z.string()).min(1),
  companyName: z.string().min(1).max(255).optional(),
  pipelineName: z.string().min(1).max(100),
});

function pipelineInUse() {
  return NextResponse.json(
    apiFail(ONBOARDING_PIPELINE_IN_USE, ONBOARDING_PIPELINE_IN_USE_MESSAGE),
    { status: 409 },
  );
}

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'settings', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const denied = requirePerm(ctx, 'settings.manage');
    if (denied) return denied;

    const rawBody = await readJsonBody(request);
    const validated = validateBody(provisionSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // finder4 #4: refuse a re-run on a workspace whose default pipeline holds
    // deals, before any module is installed. The same check runs again under
    // a per-tenant lock inside the transaction below.
    if (await defaultPipelineHasDeals(db, ctx.tenantId)) {
      return pipelineInUse();
    }

    // #2633: templates resolve from product_templates (DB), not the old
    // hardcoded map — superadmin-authored/edited templates work here too.
    const template = await resolveTemplate(v.templateId);

    // Install modules for the tenant based on the selected template.
    // Best-effort per module; report ACTUAL counts (never the template size).
    // #5305: modules the plan does not include, or paid add-ons not bought, are skipped and
    // reported as modulesSkipped.
    const { installed: modulesInstalled, failed: modulesFailed, skipped: modulesSkipped } =
      await installTemplateModules(ctx.tenantId, v.templateId, { asTenant: true });

    // Create the primary pipeline with stages from the template
    const pipelineStages = template?.pipelines?.[0]?.stages ?? [
      'Lead', 'Qualified', 'Proposal', 'Negotiation', 'Won', 'Lost',
    ];

    const [newPipeline] = await db.transaction(async (tx) => {
      await lockOnboardingProvision(tx, ctx.tenantId);
      if (await defaultPipelineHasDeals(tx, ctx.tenantId)) throw new OnboardingPipelineInUseError();

      // Find existing default pipelines for this tenant
      const existingDefaults = await tx.select({ id: pipelines.id })
        .from(pipelines)
        .where(and(eq(pipelines.tenantId, ctx.tenantId), eq(pipelines.isDefault, true)));

      let pipelineId: string;

      if (existingDefaults.length > 0) {
        // Update the first existing default pipeline in place to avoid FK violations
        // on deals.stageId which references dealStages.id without ON DELETE CASCADE
        const primaryPipeline = existingDefaults[0]!;
        pipelineId = primaryPipeline.id;

        // Update pipeline name
        await tx.update(pipelines)
          .set({ name: v.pipelineName.trim() })
          .where(eq(pipelines.id, pipelineId));

        // Get old stage IDs for this pipeline
        const oldStages = await tx.select({ id: dealStages.id })
          .from(dealStages)
          .where(and(eq(dealStages.tenantId, ctx.tenantId), eq(dealStages.pipelineId, pipelineId)));

        if (oldStages.length > 0) {
          const oldStageIds = oldStages.map(s => s.id);

          // Insert new stages first so we have a valid target for deal reassignment
          const insertedStages = await tx.insert(dealStages).values(
            pipelineStages.map((stage, idx) => ({
              tenantId: ctx.tenantId,
              pipelineId,
              name: stage,
              order: idx,
            }))
          ).returning();

          // Reassign any deals that reference old stages to the first new stage
          const firstNewStageId = insertedStages[0]?.id;
          if (firstNewStageId) {
            await tx.update(deals)
              .set({ stageId: firstNewStageId })
              .where(and(
                eq(deals.tenantId, ctx.tenantId),
                inArray(deals.stageId, oldStageIds)
              ));
          }

          // Now safe to delete old stages (no FK references remain)
          await tx.delete(dealStages).where(
            and(eq(dealStages.tenantId, ctx.tenantId), inArray(dealStages.id, oldStageIds))
          );
        } else {
          // No existing stages, just insert new ones
          await tx.insert(dealStages).values(
            pipelineStages.map((stage, idx) => ({
              tenantId: ctx.tenantId,
              pipelineId,
              name: stage,
              order: idx,
            }))
          );
        }

        // Remove any additional duplicate default pipelines (keep only the primary)
        if (existingDefaults.length > 1) {
          const extraPipelineIds = existingDefaults.slice(1).map(p => p.id);

          const extraStages = await tx.select({ id: dealStages.id })
            .from(dealStages)
            .where(and(eq(dealStages.tenantId, ctx.tenantId), inArray(dealStages.pipelineId, extraPipelineIds)));

          if (extraStages.length > 0) {
            const extraStageIds = extraStages.map(s => s.id);
            // Reassign deals from extra pipeline stages to the first new stage
            const firstStage = await tx.select({ id: dealStages.id })
              .from(dealStages)
              .where(and(eq(dealStages.tenantId, ctx.tenantId), eq(dealStages.pipelineId, pipelineId)))
              .limit(1);

            if (firstStage[0]) {
              await tx.update(deals)
                .set({ stageId: firstStage[0].id })
                .where(and(
                  eq(deals.tenantId, ctx.tenantId),
                  inArray(deals.stageId, extraStageIds)
                ));
            }

            await tx.delete(dealStages).where(
              and(eq(dealStages.tenantId, ctx.tenantId), inArray(dealStages.id, extraStageIds))
            );
          }

          await tx.delete(pipelines).where(
            and(eq(pipelines.tenantId, ctx.tenantId), inArray(pipelines.id, extraPipelineIds))
          );
        }
      } else {
        // No existing default pipeline, create a new one
        const [p] = await tx.insert(pipelines).values({
          tenantId: ctx.tenantId,
          name: v.pipelineName.trim(),
          isDefault: true,
        }).returning();

        if (!p) throw new Error('Failed to create pipeline');
        pipelineId = p.id;

        await tx.insert(dealStages).values(
          pipelineStages.map((stage, idx) => ({
            tenantId: ctx.tenantId,
            pipelineId,
            name: stage,
            order: idx,
          }))
        );
      }

      await applyTemplate({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        blueprint: {
          custom_fields: template?.custom_fields,
          pipelines: (template?.pipelines ?? []).slice(1),
          automations: template?.automations,
        },
        tx,
      });

      await tx.insert(onboardingProgress).values({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        stepName: 'onboarding_complete',
        isCompleted: true,
        completedAt: new Date(),
      }).onConflictDoUpdate({
        target: [onboardingProgress.tenantId, onboardingProgress.userId, onboardingProgress.stepName],
        targetWhere: sql`${onboardingProgress.deletedAt} IS NULL`,
        set: { isCompleted: true, completedAt: new Date(), updatedAt: new Date() },
      });

      return [{ id: pipelineId }];
    });

    return NextResponse.json({
      ok: true,
      pipelineId: newPipeline?.id ?? null,
      modulesInstalled,
      ...(modulesFailed.length > 0 ? { modulesFailed } : {}),
      ...(modulesSkipped.length > 0 ? { modulesSkipped } : {}),
    }, { status: 201 });
  } catch (err: unknown) {
    if (err instanceof OnboardingPipelineInUseError) return pipelineInUse();
    await logError({ error: err, context: 'onboarding POST', requestMethod: 'POST' });
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
  const limited = await rateLimitMutating(request, 'settings', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const rawBody = await readJsonBody(request);
    const validated = validateBody(onboardingStepSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const guardResult = await concurrencyGuard(db, onboardingProgress, undefined, ctx.tenantId, (rawBody as Record<string, unknown>).expectedUpdatedAt as string | Date | null | undefined);
    if (guardResult) return guardResult;

    if (v.complete) {
      await db.insert(onboardingProgress).values({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        stepName: 'onboarding_complete',
        isCompleted: true,
        completedAt: new Date(),
      }).onConflictDoUpdate({
        target: [onboardingProgress.tenantId, onboardingProgress.userId, onboardingProgress.stepName],
        targetWhere: sql`${onboardingProgress.deletedAt} IS NULL`,
        set: { isCompleted: true, completedAt: new Date() }
      });
    } else if (v.step) {
      await db.insert(onboardingProgress).values({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        stepName: v.step,
        isCompleted: true,
        completedAt: new Date(),
      }).onConflictDoUpdate({
        target: [onboardingProgress.tenantId, onboardingProgress.userId, onboardingProgress.stepName],
        targetWhere: sql`${onboardingProgress.deletedAt} IS NULL`,
        set: { isCompleted: true, completedAt: new Date() }
      });
    }
    return NextResponse.json({ ok: true });  } catch (err) {
    // apiError() answers these as 4xx (23503 -> 400, 23505 -> 409, …): a
    // caller mistake is not a platform incident and must not be filed in
    // error_logs. The stale-tenant FK insert this fixes was exactly that.
    if (!clientErrorFromDbCode(err, 'PATCH')) {
      await logError({ error: err, context: 'onboarding PATCH', requestMethod: 'PATCH' });
    }
    return apiError(err);
  }
});


