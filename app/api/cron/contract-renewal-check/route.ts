/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Contract Renewal Check — runs daily
 * Finds contracts ending within 30/14/7/3 days and sends reminders.
 * Creates in-app notifications + emails for contract owners/assignees.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { reminderWindows, utcDateStr } from '@/lib/cron/renewal-windows';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { contracts, tenants, users, activities } from '@/drizzle/schema';
import { eq, and, isNull, lte, sql } from 'drizzle-orm';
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
  if (!await verifyCronSecret(request, { job: 'contract-renewal-check' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:contract-renewal-check', 3600);
  if (refusal) return refusal;

  try {
    let remindersSent = 0;
    let expiredCount = 0;
    // #3315: contracts that were in a reminder window but had no active member
    // to receive it. Reported rather than folded into `remindersSent`.
    let remindersWithoutRecipient = 0;
    let emailsRejected = 0;
    let notificationsRejected = 0;

    // #2997: UTC calendar windows. The old form mixed local midnight with
    // `toISOString()` (one day early east of Greenwich) and then recomputed
    // `days` independently, so every window self-canceled on a TZ=IST host.
    const windows = reminderWindows(new Date(), REMINDER_DAYS);
    const daysByEndDate = new Map(windows.map((w) => [w.targetStr, w.days]));
    const targetStrs = windows.map((w) => w.targetStr);

    // contracts, activities and notifications each enforce a plain
    // tenant_isolation policy with no super-admin branch, so the bare `db`
    // handle (whose tenant GUC the pool pins to '') sees none of their rows.
    // The work has to run once per tenant — see lib/cron/tenant-scope.ts.
    const sweep = await sweepTenants('cron/contract-renewal-check', async (tenantId) => {
      // ONE query for all reminder windows (was 4 serial day-queries).
      const endingSoon = await db.select({
        id: contracts.id,
        title: contracts.title,
        contractNumber: contracts.contractNumber,
        endDate: contracts.endDate,
        totalValue: contracts.totalValue,
        tenantId: contracts.tenantId,
        contactId: contracts.contactId,
      })
      .from(contracts)
      .where(and(
        eq(contracts.tenantId, tenantId),
        eq(contracts.status, 'active'),
        isNull(contracts.deletedAt),
        sql`(${contracts.endDate})::date IN (${sql.join(targetStrs.map(s => sql`${s}::date`), sql`, `)})`,
      ));

      // Batch dedup: one query for all (contract, days) combos (was N).
      const sentRows = endingSoon.length > 0 ? await db.select({
        entityId: activities.entityId,
        metadata: activities.metadata,
      })
      .from(activities)
      .where(and(
        eq(activities.tenantId, tenantId),
        eq(activities.entityType, 'contract'),
        eq(activities.eventType, 'contract_renewal_reminder'),
        sql`${activities.entityId} IN (${sql.join(endingSoon.map(c => sql`${c.id}`), sql`, `)})`,
      )) : [];
      const sentSet = new Set(sentRows.map(r =>
        `${r.entityId}:${(r.metadata as { reminder_days?: unknown } | null)?.reminder_days}`
      ));

      // Batch members per tenant (was N contract-scoped queries).
      const tenantIds = [...new Set(endingSoon.map(c => c.tenantId))];
      const membersByTenant = new Map<string, { userId: string; email: string | null; fullName: string | null }[]>();
      await Promise.all(tenantIds.map(async (tid) => {
        const members = await db.select({
          userId: users.id,
          email: users.email,
          fullName: users.fullName,
        })
        .from(users)
        .innerJoin(
          sql`(SELECT user_id FROM tenant_members WHERE tenant_id = ${tid} AND status = 'active') tm`,
          sql`tm.user_id = ${users.id}`
        )
        .where(eq(users.isSuperAdmin, false));
        // The active-member join can answer empty for a tenant that still has
        // a responsible person: the owner may not be in tenant_members, or may
        // be the only member and a super admin (excluded above). Fall back to
        // the owner rather than declaring the tenant unreachable.
        if (members.length === 0) {
          const owners = await db.select({
            userId: users.id,
            email: users.email,
            fullName: users.fullName,
          })
          .from(tenants)
          .innerJoin(users, eq(users.id, tenants.ownerId))
          .where(eq(tenants.id, tid));
          members.push(...owners);
        }
        membersByTenant.set(tid, members);
      }));
      let recipientWarningLogged = false;

      for (const contract of endingSoon) {
        // #2997: the day count comes from the same UTC window the SQL matched —
        // no independent local-midnight recomputation that can disagree with it.
        const days = contract.endDate == null
          ? undefined
          : daysByEndDate.get(utcDateStr(contract.endDate));
        if (days === undefined) continue;

        // Deduplication: skip (contract + days) combos already reminded
        if (sentSet.has(`${contract.id}:${days}`)) continue;

        const members = membersByTenant.get(contract.tenantId) ?? [];
        // #3315: the recipient read came back empty, so this reminder goes to
        // nobody. Nothing is sent, no dedup marker is written and nothing is
        // counted as reminded — a run that notified nobody has to be visible,
        // and it must stay retryable for when the tenant has a member again.
        if (members.length === 0) {
          remindersWithoutRecipient++;
          if (!recipientWarningLogged) {
            recipientWarningLogged = true;
            // Not an error-level exception: the tenant has no member AND no
            // owner to notify. The run already reports ok:false and the count,
            // so a warning keeps it visible without filing a GitHub issue.
            void logError({
              error: new Error(`No active member to receive the contract renewal reminders for this tenant`),
              context: `cron/contract-renewal-check recipients tenant=${tenantId}`,
              level: 'warning',
              captureToSentry: false,
            });
          }
          continue;
        }

        const expiryDate = new Date(contract.endDate ?? new Date());
        const dateStr = expiryDate.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

        // Member sends run concurrently (each guarded); DB reads above are done.
        let emailRejected = false;
        await Promise.allSettled(members.map(async (member) => {
          // In-app notification
          const delivered = await createNotification({
            userId: member.userId,
            tenantId: contract.tenantId,
            type: 'contract_renewal',
            title: `Contract "${contract.title}" expires in ${days} days`,
            body: `${contract.contractNumber || 'Contract'} expires on ${dateStr}. Total value: $${Number(contract.totalValue || 0).toFixed(2)}`,
            link: `/tenant/contracts/${contract.id}`,
            entity_type: 'contract',
            entity_id: contract.id,
            metadata: { contract_id: contract.id, reminder_days: days, end_date: contract.endDate },
          }).catch((err) => {
            logError({ error: err, context: 'contract-renewal-notification' });
            return false;
          });
          if (!delivered) notificationsRejected++;

          // Email
          if (member.email) {
            // #3045: sendEmail resolves {success:false} — the .catch() could
            // never fire and allSettled reports it as fulfilled, so rejected
            // reminder emails were doubly invisible.
            const emailResult = await sendEmail({
              to: member.email, tenantId: contract.tenantId,
              subject: `Contract "${contract.title}" expires in ${days} days`,
              html: renderEmailLayout({ title: 'Contract Renewal Reminder', bodyHtml: `<div style="max-width:520px;margin:0 auto;padding:32px">
              <h2 style="color:#111827">Contract Renewal Reminder</h2>
              <p style="color:#6b7280">Hi ${escapeHtml(String(member.fullName || 'there'))},</p>
              <p style="color:#6b7280">The contract <strong>${escapeHtml(String(contract.title))}</strong> (${escapeHtml(String(contract.contractNumber || 'N/A'))}) expires on <strong>${dateStr}</strong> (${days} days).</p>
              <p style="color:#6b7280">Total value: $${Number(contract.totalValue || 0).toFixed(2)}</p>
              <a href="${process.env.NEXT_PUBLIC_APP_URL}/tenant/contracts/${contract.id}" style="display:inline-block;background:#7c3aed;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600;margin-top:16px">View Contract →</a>
            </div>` }),
              text: `Contract "${contract.title}" expires on ${dateStr} (${days} days). Total value: $${Number(contract.totalValue || 0).toFixed(2)}. View: ${process.env.NEXT_PUBLIC_APP_URL}/tenant/contracts/${contract.id}`,
            });
            if (!emailResult.success) {
              emailRejected = true;
              emailsRejected++;
              void logError({ error: new Error(`Contract reminder email rejected: ${emailResult.error ?? 'provider failure'}`), context: 'cron/contract-renewal-check email' });
            }
          }
        }));

        // Withhold the marker when either channel failed so the next run
        // retries this contract+days combo instead of skipping forever.
        if (emailRejected || notificationsRejected > 0) continue;

        // Log activity for deduplication
        await db.insert(activities).values({
          tenantId: contract.tenantId,
          entityType: 'contract',
          entityId: contract.id,
          eventType: 'contract_renewal_reminder',
          description: `Renewal reminder sent: ${contract.title} expires in ${days} days`,
          metadata: { reminder_days: days, end_date: contract.endDate },
        }).catch((err) => {
          logger.warn('[cron-contract] Failed to log activity', {
            contractId: contract.id, error: err instanceof Error ? err.message : String(err),
          });
        });

        remindersSent++;
      }

      // Expire contracts past their end date
      const expired = await db.update(contracts)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(and(
          eq(contracts.tenantId, tenantId),
          eq(contracts.status, 'active'),
          lte(contracts.endDate, new Date().toISOString().slice(0, 10)),
          isNull(contracts.deletedAt),
        ))
        .returning({ id: contracts.id });

      expiredCount += expired.length;
    });

    return NextResponse.json({
      // #3315: an empty recipient read is a failed run, not a clean one. A green
      // scheduler response while contracts run out unannounced is what the
      // per-tenant sweep was written to prevent, one level further down.
      ok: sweep.failed.length === 0 && remindersWithoutRecipient === 0 && emailsRejected === 0 && notificationsRejected === 0,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
      remindersSent,
      reminders_without_recipient: remindersWithoutRecipient,
      expired: expiredCount,
    });
  } catch (err) {
    void logError({ error: err, context: 'cron/contract-renewal-check' });
    return apiError(err);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('contract-renewal-check', cronRouteHandler);
