/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { apiFail } from '@/lib/api/api-envelope';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';

/**
 * Executes schedule-triggered workflows (#4754).
 *
 * Runs every five minutes; the runner resolves the latest cron occurrence in
 * that window per workflow and skips an occurrence that already has an
 * execution row, so overlapping or late ticks cannot double-run a flow.
 */
async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'run-scheduled-workflows' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  const refusal = await refuseIfCronLockHeld('cron:run-scheduled-workflows', 5 * 60);
  if (refusal) return refusal;

  try {
    // Lazy: the executor graph is large and this route is on the public cron
    // surface, so it must not join the route's static import graph.
    const { runDueScheduledWorkflows } = await import('@/lib/automation/scheduled-workflows');
    const result = await runDueScheduledWorkflows();
    return NextResponse.json({
      ok: result.failed === 0 && result.tenantsFailed === 0,
      ...result,
    });
  } catch (error) {
    void logError({ error, context: 'cron/run-scheduled-workflows' });
    return apiError(error, 'Internal server error', 500);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('run-scheduled-workflows', cronRouteHandler);
