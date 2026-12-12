/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { markOnboardingComplete, recordOnboardingStep } from '@/lib/onboarding/check';
import { ModuleRegistry } from '@/lib/modules/registry';
import { z } from 'zod';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { db } from '@/drizzle/db';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';

/**
 * POST /api/tenant/onboarding/complete
 * 
 * Called when user finishes the onboarding wizard.
 * Marks onboarding as complete and installs selected modules.
 *
 * Body: {
 *   product_id: string,
 *   modules: string[],
 *   company_name?: string,
 *   pipeline_name?: string,
 * }
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'onboarding', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const validated = validateBody(z.object({
      product_id: z.string().optional(),
      modules: z.array(z.string()).max(50).refine((ids) => new Set(ids).size === ids.length, 'modules must be unique').default([]),
      company_name: z.string().optional(),
      pipeline_name: z.string().optional(),
    }), await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;
    const { product_id, modules, company_name, pipeline_name } = validated.data;

    // Install selected modules FIRST, best-effort. Each install runs in its own
    // transaction (see ModuleRegistry.install) and returns { ok, error } rather
    // than throwing, so a single module failing does not abort onboarding — the
    // intended product behavior. We surface how many succeeded in the response.
    let modulesInstalled = 0;

    // #4513: installing modules is tenant-wide configuration — the modules
    // route requires an admin for the same call. A non-admin completing their
    // own onboarding still records their steps below; installs are skipped.
    const installable = ctx.isAdmin ? modules : [];
    await Promise.allSettled(
      installable.map(async (moduleId: string) => {
        try {
          const result = await ModuleRegistry.install(ctx.tenantId, moduleId, ctx.userId);
          if (result.ok) {
            modulesInstalled++;
          } else {
            await logError({ error: result.error, context: 'Onboarding module install', requestMethod: 'POST', tenantId: ctx.tenantId, userId: ctx.userId, metadata: { moduleId } });
          }
        } catch (err) {
          await logError({ error: err, context: 'Onboarding module install', requestMethod: 'POST', tenantId: ctx.tenantId, userId: ctx.userId, metadata: { moduleId } });
          // Don't fail the whole onboarding for one module
        }
      })
    );

    // Record onboarding-progress writes atomically (#1049). Previously these ran
    // sequentially without a transaction, so a failure partway (e.g. after
    // recording product_selected but before markOnboardingComplete) left the
    // onboarding state inconsistent. Wrapping them in a single transaction makes
    // the progress state all-or-nothing.
    await db.transaction(async (tx) => {
      // Record which product they chose
      if (product_id) {
        await recordOnboardingStep(ctx.tenantId, ctx.userId, `product_selected:${product_id}`, tx);
      }

      // Record setup info
      if (company_name) {
        await recordOnboardingStep(ctx.tenantId, ctx.userId, 'company_name_set', tx);
      }
      if (pipeline_name) {
        await recordOnboardingStep(ctx.tenantId, ctx.userId, 'pipeline_configured', tx);
      }

      // Mark onboarding as fully complete
      await markOnboardingComplete(ctx.tenantId, ctx.userId, tx);
    });

    return NextResponse.json({
      success: true,
      message: 'Onboarding complete! Your workspace is ready.',
      modules_installed: modulesInstalled,
    });
 
 
  } catch (err) {
    await logError({ error: err, context: 'Onboarding Complete', requestMethod: 'POST' });
    return apiError(err);
  }
});

/**
 * GET /api/tenant/onboarding/complete
 * Check if current user has completed onboarding.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { hasCompletedOnboarding } = await import('@/lib/onboarding/check');
    const completed = await hasCompletedOnboarding(ctx.tenantId, ctx.userId);

    return NextResponse.json({ completed });
 
 
  } catch (_err) {
    void logError({ error: _err, context: 'tenant/onboarding/complete GET' });
    return NextResponse.json({ completed: false }); // Don't block on error
  }
});
