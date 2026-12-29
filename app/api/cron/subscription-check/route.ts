/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { logError } from '@/lib/errors-server';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { tenants, subscriptions, billingEvents } from '@/drizzle/schema';
import { eq, and, lt, ne, or, sql, inArray } from 'drizzle-orm';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { logger } from '@/lib/logger';
import { apiFail } from '@/lib/api/api-envelope';


/**
 * POST /api/cron/subscription-check
 *
 * Fallback cron for missed Stripe cancellation webhooks.
 * Stripe retries failed webhooks for ~3 days then gives up.
 * If `customer.subscription.deleted` never arrives, the tenant
 * stays on a paid plan past current_period_end forever.
 *
 * This cron catches those stragglers:
 * - Selects subscriptions where current_period_end is > 1 hour past
 * - AND Stripe status is terminal (canceled/incomplete_expired/unpaid)
 *   OR cancel_at_period_end was set
 * - AND the tenant is still on a non-free plan
 *
 * For each match: downgrade to free, null out subscription IDs,
 * write a billingEvent with reason='fallback_cron'.
 *
 * Schedule: daily at 05:00 UTC (see vercel.json / crontab)
 *
 * TENANT SCOPE: `subscriptions` and `billing_events` carry only the plain
 * tenant_isolation policy (USING `tenant_id IS NULL OR tenant_id =
 * current_setting('app.current_tenant')::uuid`, no super-admin branch), so the
 * unscoped version of this job selected zero rows and reported a clean daily
 * run while downgrading nobody. The scan+downgrade now runs once per tenant —
 * see lib/cron/tenant-scope.ts. `tenants` is readable from any context
 * (tenants_read_all USING true) and its tenants_authenticated_update policy
 * admits the downgrade once app.current_user is set, which the sweep does.
 */
async function cronRouteHandler(request: Request) {
  if (!await verifyCronSecret(request, { job: 'subscription-check' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:subscription-check', 3600);
  if (refusal) return refusal;

  try {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

    let scanned = 0;
    let downgraded = 0;
    let failed = 0;

    const sweep = await sweepTenants('cron/subscription-check', async (tenantId) => {
      // Find subscriptions that should have been downgraded, for THIS tenant only.
      // The tenantId filter is redundant with the RLS context but keeps the
      // statement's intent explicit and bounds the join if the context is ever
      // widened.
      const staleSubscriptions = await db
        .select({
          subscriptionId: subscriptions.id,
          tenantId: subscriptions.tenantId,
          stripeStatus: subscriptions.status,
          cancelAtPeriodEnd: subscriptions.cancelAtPeriodEnd,
          currentPeriodEnd: subscriptions.currentPeriodEnd,
        })
        .from(subscriptions)
        .innerJoin(tenants, eq(tenants.id, subscriptions.tenantId))
        .where(
          and(
            eq(subscriptions.tenantId, tenantId),
            // Period has ended (with 1-hour grace for late webhooks)
            lt(subscriptions.currentPeriodEnd, oneHourAgo),
            // Tenant is still on a paid plan
            ne(tenants.planId, 'free'),
            // Stripe says it's terminal OR cancel was requested
            or(
              sql`${subscriptions.status} IN ('canceled', 'incomplete_expired', 'unpaid')`,
              eq(subscriptions.cancelAtPeriodEnd, true)
            )
          )
        );

      scanned += staleSubscriptions.length;

      if (staleSubscriptions.length === 0) return;

      try {
        // #1106: downgrade touches tenants + subscriptions + billing events —
        // wrap all writes in one transaction so a partial failure can't leave
        // the tenant half-downgraded.
        await db.transaction(async (tx) => {
          // Downgrade tenant to free
          await tx
            .update(tenants)
            .set({
              planId: 'free',
              status: 'cancelled',
              updatedAt: new Date(),
            })
            // #3407: the stale-subscription read above is unlocked. Claim the
            // from-state so a tenant that was upgraded/reactivated in the gap
            // is not written back to cancelled by this fallback job.
            // Scoped to THIS tenant. Without eq(tenants.id) the statement named every trialing/active/past_due
            // workspace; the tenant-update trigger (42501 "tenant update outside active workspace") rejected it,
            // so no fallback downgrade ever succeeded and the job failed daily.
            .where(and(eq(tenants.id, tenantId), inArray(tenants.status, ['trialing', 'active', 'past_due'])));

          const subIds = staleSubscriptions.map(s => s.subscriptionId);

          // Clean subscription rows
          await tx
            .update(subscriptions)
            .set({
              planId: 'free',
              stripeSubscriptionId: null,
              cancelAtPeriodEnd: false,
              updatedAt: new Date(),
            })
            .where(and(
              inArray(subscriptions.id, subIds),
              eq(subscriptions.tenantId, tenantId),
            ));

          // Audit trail
          const events = staleSubscriptions.map(sub => ({
            tenantId: sub.tenantId,
            eventType: 'subscription_downgraded' as const,
            metadata: {
              reason: 'fallback_cron',
              previous_status: sub.stripeStatus,
              period_end: sub.currentPeriodEnd?.toISOString(),
              detected_at: new Date().toISOString(),
            },
          }));

          if (events.length > 0) {
            await tx.insert(billingEvents).values(events);
          }
        });

        downgraded += staleSubscriptions.length;
      } catch (err) {
        failed += staleSubscriptions.length;
        void logError({ error: err, context: 'cron/subscription-check tenant bulk', tenantId });
      }
    });

    logger.info(`[subscription-check] Scanned ${scanned}, downgraded ${downgraded}, failed ${failed}`);

    return NextResponse.json({
      // `ok` follows the same contract as the other swept crons (sla-check,
      // process-sequences): false when a tenant aborted the sweep. Per-subscription
      // downgrade failures are counted separately in `failed` — alert on that being
      // non-zero, because a swallowed failure leaves a tenant stuck on a dead plan.
      ok: sweep.failed.length === 0,
      scanned,
      downgraded,
      failed,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    void logError({ error: err, context: 'cron/subscription-check' });
    return NextResponse.json(
      { error: 'Internal error' },
      { status: 500 }
    );
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('subscription-check', cronRouteHandler);
