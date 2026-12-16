/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { logError } from '@/lib/errors-server';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { NextRequest, NextResponse } from 'next/server';
import { retryFailedWebhooks, drainDeletedWebhookQueue } from '@/lib/webhooks';
import { purgeOldDLQEntries } from '@/lib/webhooks/dlq';
// The retry scan is cross-tenant and the DLQ purge writes dead_letter_queue,
// whose policy admits only the super-admin context (NUCRM-A). Pin one client
// and mark it so the helpers below inherit the context.
import { withApiRoute } from '@/lib/api/with-api-route';
import { setSuperAdminContext } from '@/lib/db/rls';
import { apiFail } from '@/lib/api/api-envelope';

const cronRouteHandler = withApiRoute(async (req: NextRequest) => {
  if (!await verifyCronSecret(req, { job: 'retry-webhooks' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:retry-webhooks', 300);
  if (refusal) return refusal;
  try {
    await setSuperAdminContext();
    const retried = await retryFailedWebhooks();

    // #2390: the sweep above now skips rows whose integration was deleted, which
    // stops the traffic but leaves them queued forever. Retire them here and say
    // how many, so the count is in the response the scheduler logs rather than
    // only in a warning line nobody reads.
    const retired = await drainDeletedWebhookQueue();

    // Purge dead letter queue entries older than 30 days
    let purged = 0;
    let purgeFailed = false;
    try {
      purged = await purgeOldDLQEntries(30);
    } catch (purgeErr) {
      // A failed purge is failed work: surface it in the response instead of
      // letting dlqPurged:0 read as "nothing was old enough to purge".
      purgeFailed = true;
      void logError({ error: purgeErr, context: 'cron/retry-webhooks DLQ purge', level: 'warning' });
    }

    return NextResponse.json({ ok: !purgeFailed, retried, retiredDeleted: retired, dlqPurged: purged, dlqPurgeFailed: purgeFailed });
  } catch (err) {
    void logError({ error: err, context: 'cron/retry-webhooks' });
    return NextResponse.json(apiFail('FAILED_TO_RETRY_WEBHOOKS', 'Failed to retry webhooks'), { status: 500 });
  }
});

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('retry-webhooks', cronRouteHandler);
