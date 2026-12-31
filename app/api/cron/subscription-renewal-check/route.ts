/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Subscription Renewal Check — runs daily
 * Finds service subscriptions ending within 30/14/7/3 days and sends reminders.
 * Also handles auto-renewal logging and past-due detection.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { reminderWindows } from '@/lib/cron/renewal-windows';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { serviceSubscriptions, users, activities } from '@/drizzle/schema';
import { eq, and, isNull, lte, sql, inArray } from 'drizzle-orm';
import { logger } from '@/lib/logger';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { createNotification } from '@/lib/notifications';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { apiFail } from '@/lib/api/api-envelope';
import { escapeHtml } from '@/lib/email/escape-html';

const REMINDER_DAYS = [30, 14, 7, 3];

async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'subscription-renewal-check' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:subscription-renewal-check', 3600);
  if (refusal) return refusal;

  try {
    let remindersSent = 0;
    let pastDueCount = 0;
    // #3315: subscriptions that were in a reminder window but had no active
    // member to receive it — reported, never counted as sent.
    let remindersWithoutRecipient = 0;
    let emailsRejected = 0;
    let notificationsRejected = 0;

    // #2997: UTC calendar windows — the local-midnight-then-toISOString form
    // matched subscriptions one day early on hosts east of Greenwich, so the
    // "renews in N days" label was always off by one there.
    const windows = reminderWindows(new Date(), REMINDER_DAYS);

    // service_subscriptions, activities and notifications each enforce a plain
    // tenant_isolation policy with no super-admin branch, so the bare `db`
    // handle (whose tenant GUC the pool pins to '') sees none of their rows.
    // The work has to run once per tenant — see lib/cron/tenant-scope.ts.
    const sweep = await sweepTenants('cron/subscription-renewal-check', async (tenantId) => {
      let recipientWarningLogged = false;

      // Batch the recipient read once per tenant instead of once per
      // subscription: every subscription in this sweep shares the same tenant,
      // so the previous query was pure repeated round trips (#4058).
      const members = await db.select({
        userId: users.id,
        email: users.email,
        fullName: users.fullName,
      })
      .from(users)
      .innerJoin(
        sql`(SELECT user_id FROM tenant_members WHERE tenant_id = ${tenantId} AND status = 'active') tm`,
        sql`tm.user_id = ${users.id}`
      );

      for (const { days, targetStr } of windows) {

        // Find active subscriptions ending on exactly `days` from now
        const endingSoon = await db.select({
          id: serviceSubscriptions.id,
          name: serviceSubscriptions.name,
          planName: serviceSubscriptions.planName,
          status: serviceSubscriptions.status,
          currentPeriodEnd: serviceSubscriptions.currentPeriodEnd,
          amount: serviceSubscriptions.amount,
          autoRenew: serviceSubscriptions.autoRenew,
          tenantId: serviceSubscriptions.tenantId,
          contactId: serviceSubscriptions.contactId,
        })
        .from(serviceSubscriptions)
        .where(and(
          eq(serviceSubscriptions.tenantId, tenantId),
          eq(serviceSubscriptions.status, 'active'),
          isNull(serviceSubscriptions.deletedAt),
          sql`(${serviceSubscriptions.currentPeriodEnd})::date = ${targetStr}::date`,
        ));

        if (endingSoon.length === 0) continue;

        const endingSoonIds = endingSoon.map(sub => sub.id);

        const allAlreadySent = await db.select({ entityId: activities.entityId })
          .from(activities)
          .where(and(
            eq(activities.tenantId, tenantId),
            eq(activities.entityType, 'subscription'),
            inArray(activities.entityId, endingSoonIds),
            eq(activities.eventType, 'subscription_renewal_reminder'),
            sql`${activities.metadata}->>'reminder_days' = ${String(days)}`,
          ));

        const sentSet = new Set(allAlreadySent.map(a => a.entityId));

        for (const sub of endingSoon) {
          // Deduplication
          if (sentSet.has(sub.id)) continue;

          // #3315: nobody in this tenant to tell. Send nothing, write no dedup
          // marker (the next run has to retry once a member exists again), count
          // nothing as reminded, and say so.
          if (members.length === 0) {
            remindersWithoutRecipient++;
            if (!recipientWarningLogged) {
              recipientWarningLogged = true;
              void logError({
                error: new Error('No active member to receive the subscription renewal reminders for this tenant'),
                context: `cron/subscription-renewal-check recipients tenant=${tenantId}`,
              });
            }
            continue;
          }

          const endDate = new Date(sub.currentPeriodEnd ?? new Date());
          const dateStr = endDate.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

          let emailRejected = false;
          await Promise.allSettled(members.map(async (member) => {
            const delivered = await createNotification({
              userId: member.userId,
              tenantId: sub.tenantId,
              type: 'subscription_renewal',
              title: `Subscription "${sub.name}" renews in ${days} days`,
              body: `${sub.planName || 'Plan'} renews on ${dateStr}. Amount: $${Number(sub.amount || 0).toFixed(2)}/${sub.autoRenew ? 'auto-renews' : 'manual renewal'}`,
              link: `/tenant/subscriptions/${sub.id}`,
              entity_type: 'subscription',
              entity_id: sub.id,
              metadata: { subscription_id: sub.id, reminder_days: days, end_date: sub.currentPeriodEnd },
            }).catch((err) => {
              logError({ error: err, context: 'subscription-renewal-notification' });
              return false;
            });
            if (!delivered) notificationsRejected++;

            if (member.email) {
              // #3045: sendEmail resolves {success:false} — the .catch() could
              // never fire, so a rejected reminder was silent AND the dedup
              // marker below still suppressed every retry.
              const emailResult = await sendEmail({
                to: member.email, tenantId: sub.tenantId,
                subject: `Subscription "${sub.name}" renews in ${days} days`,
                html: renderEmailLayout({ title: 'Subscription Renewal Reminder', bodyHtml: `<div style="max-width:520px;margin:0 auto;padding:32px">
                <h2 style="color:#111827">Subscription Renewal Reminder</h2>
                <p style="color:#6b7280">Hi ${escapeHtml(String(member.fullName || 'there'))},</p>
                <p style="color:#6b7280">The subscription <strong>${escapeHtml(String(sub.name))}</strong> (${escapeHtml(String(sub.planName || 'Plan'))}) renews on <strong>${dateStr}</strong> (${days} days).</p>
                <p style="color:#6b7280">Amount: $${Number(sub.amount || 0).toFixed(2)} — ${sub.autoRenew ? 'Auto-renewal enabled' : 'Manual renewal required'}</p>
                <a href="${process.env.NEXT_PUBLIC_APP_URL}/tenant/subscriptions/${sub.id}" style="display:inline-block;background:#7c3aed;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600;margin-top:16px">View Subscription →</a>
              </div>` }),
                text: `Subscription "${sub.name}" renews on ${dateStr} (${days} days). Amount: $${Number(sub.amount || 0).toFixed(2)}. View: ${process.env.NEXT_PUBLIC_APP_URL}/tenant/subscriptions/${sub.id}`,
              });
              if (!emailResult.success) {
                emailRejected = true;
                emailsRejected++;
                void logError({ error: new Error(`Renewal reminder email rejected: ${emailResult.error ?? 'provider failure'}`), context: 'cron/subscription-renewal-check email' });
              }
            }
          }));

          // Withhold the marker when either channel failed so the next run
          // retries instead of permanently skipping this sub.
          if (emailRejected || notificationsRejected > 0) continue;

          await db.insert(activities).values({
            tenantId: sub.tenantId,
            entityType: 'subscription',
            entityId: sub.id,
            eventType: 'subscription_renewal_reminder',
            description: `Renewal reminder sent: ${sub.name} renews in ${days} days`,
            metadata: { reminder_days: days, end_date: sub.currentPeriodEnd },
          }).catch((err) => {
            logger.warn('[cron-subscription] Failed to log activity', {
              subscriptionId: sub.id, error: err instanceof Error ? err.message : String(err),
            });
          });

          remindersSent++;
        }
      }

      // Mark past-due subscriptions
      const pastDue = await db.update(serviceSubscriptions)
        .set({ status: 'past_due', updatedAt: new Date() })
        .where(and(
          eq(serviceSubscriptions.tenantId, tenantId),
          eq(serviceSubscriptions.status, 'active'),
          eq(serviceSubscriptions.autoRenew, false),
          lte(serviceSubscriptions.currentPeriodEnd, new Date().toISOString().slice(0, 10)),
          isNull(serviceSubscriptions.deletedAt),
        ))
        .returning({ id: serviceSubscriptions.id });

      pastDueCount += pastDue.length;
    });

    return NextResponse.json({
      // #3315: an empty recipient read fails the run — see contract-renewal-check.
      ok: sweep.failed.length === 0 && remindersWithoutRecipient === 0 && emailsRejected === 0 && notificationsRejected === 0,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
      remindersSent,
      reminders_without_recipient: remindersWithoutRecipient,
      pastDue: pastDueCount,
    });
  } catch (err) {
    void logError({ error: err, context: 'cron/subscription-renewal-check' });
    return apiError(err);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('subscription-renewal-check', cronRouteHandler);
