/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { apiFail } from '@/lib/api/api-envelope';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { syncMailbox } from '@/lib/email-sync/sync';

/**
 * Syncs connected mailboxes (#4762).
 *
 * Every connected mailbox is pulled once per tenant under that tenant's RLS
 * context; one mailbox's provider failure is recorded in the sweep and does not
 * stop the others. Runs every 15 minutes.
 */
async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'email-sync' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  const refusal = await refuseIfCronLockHeld('cron:email-sync', 15 * 60);
  if (refusal) return refusal;

  try {
    let mailboxes = 0;
    let threads = 0;
    let messages = 0;
    let skipped = 0;

    const sweep = await sweepTenants('cron/email-sync', async (tenantId) => {
      const result = await syncMailbox(tenantId);
      if (result.error) return;
      mailboxes++;
      threads += result.threads;
      messages += result.messages;
      skipped += result.skipped;
    });

    return NextResponse.json({
      ok: sweep.failed.length === 0,
      mailboxes,
      threads,
      messages,
      skipped,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
    });
  } catch (error) {
    void logError({ error, context: 'cron/email-sync' });
    return apiError(error, 'Internal server error', 500);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('email-sync', cronRouteHandler);
