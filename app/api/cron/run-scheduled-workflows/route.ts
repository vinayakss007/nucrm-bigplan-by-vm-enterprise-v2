/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecret } from '@/lib/auth/cron';
import { cronLockRefusalResponse, instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { runSweepExclusively } from '@/lib/cron/sweep-claim';
import { apiFail } from '@/lib/api/api-envelope';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';

/**
 * Executes schedule-triggered workflows (#4754).
 *
 * Runs every five minutes; the runner resolves the latest cron occurrence in
 * that window per workflow and skips an occurrence that already has an
 * execution row. That skip is a check-then-act read, so it only holds while
 * sweeps never overlap: the Redis lock below is a TTL key that can lapse
 * under a long sweep (or fail open), so the sweep itself runs under an
 * atomic Postgres advisory claim (database audit H5) and a second,
 * overlapping sweep answers 423 instead of double-running a flow.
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
    const claim = await runSweepExclusively('run-scheduled-workflows', () => runDueScheduledWorkflows());
    if (!claim.acquired) return cronLockRefusalResponse('cron:run-scheduled-workflows');
    const result = claim.value;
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
