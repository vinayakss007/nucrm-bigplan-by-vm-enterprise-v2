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
import { deliverStaleWorkflowOutbox } from '@/lib/automation/workflow-outbox-sweep';

/**
 * Resumes workflow runs suspended on a long wait (#4755).
 *
 * Runs every five minutes; each due wait is resumed in its own locked
 * transaction, so an overlapping tick cannot run the same wait twice.
 *
 * #5304: first it delivers workflow sends still pending in the outbox ten
 * minutes after the commit that queued them (the run stopped before sending),
 * claiming each row so nothing is sent twice, and finalises runs whose last
 * send that was. It runs before the resumes so a resumed run's final status
 * already counts those sends.
 *
 * #5341: at most once an hour the same pass deletes 'sent' and 'failed'
 * outbox rows older than WORKFLOW_OUTBOX_RETENTION_DAYS (default 30).
 */
async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'resume-workflow-waits' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  const refusal = await refuseIfCronLockHeld('cron:resume-workflow-waits', 5 * 60);
  if (refusal) return refusal;

  try {
    const outbox = await deliverStaleWorkflowOutbox();
    const result = await resumeDueWorkflowWaits();
    return NextResponse.json({
      ok: result.failed === 0 && result.tenantsFailed === 0 && outbox.tenantsFailed === 0,
      tenants_checked: result.tenantsVisited,
      tenants_skipped: result.tenantsSkipped,
      tenants_failed: result.tenantsFailed,
      resumed: result.resumed,
      resuspended: result.resuspended,
      skipped: result.skipped,
      failed: result.failed,
      outbox: {
        sent: outbox.sent,
        failed: outbox.failed,
        lost_claims: outbox.lostClaims,
        stuck: outbox.stuck,
        finalised: outbox.finalised,
        purged: outbox.purged,
        purge_ran: outbox.purgeRan,
        tenants_failed: outbox.tenantsFailed,
      },
    });
  } catch (error) {
    void logError({ error, context: 'cron/resume-workflow-waits' });
    return apiError(error, 'Internal server error', 500);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('resume-workflow-waits', cronRouteHandler);
