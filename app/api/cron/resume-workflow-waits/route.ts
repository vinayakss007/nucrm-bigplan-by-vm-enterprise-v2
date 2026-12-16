/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { logError } from '@/lib/errors-server';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { resumeDueWorkflowWaits } from '@/lib/automation/workflow-executor';

/**
 * Resumes workflow runs suspended on a long wait (#4755).
 *
 * Runs every five minutes; each due wait is resumed in its own locked
 * transaction, so an overlapping tick cannot run the same wait twice.
 */
async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'resume-workflow-waits' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  const refusal = await refuseIfCronLockHeld('cron:resume-workflow-waits', 5 * 60);
  if (refusal) return refusal;

  try {
    const result = await resumeDueWorkflowWaits();
    return NextResponse.json({
      ok: result.failed === 0 && result.tenantsFailed === 0,
      tenants_checked: result.tenantsVisited,
      tenants_skipped: result.tenantsSkipped,
      tenants_failed: result.tenantsFailed,
      resumed: result.resumed,
      resuspended: result.resuspended,
      skipped: result.skipped,
      failed: result.failed,
    });
  } catch (error) {
    void logError({ error, context: 'cron/resume-workflow-waits' });
    return apiError(error, 'Internal server error', 500);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('resume-workflow-waits', cronRouteHandler);
