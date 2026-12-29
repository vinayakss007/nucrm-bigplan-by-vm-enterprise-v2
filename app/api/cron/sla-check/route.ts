/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { supportTickets, slaPolicies, slaBreaches, users, tenantMembers } from '@/drizzle/schema';
import { eq, and, isNull, gt, inArray, sql } from 'drizzle-orm';
import { createNotification } from '@/lib/notifications';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { checkSLABreach, DEFAULT_SLA_TIMES, type SLADefinition } from '@/lib/sla';
import { apiFail } from '@/lib/api/api-envelope';
import { escapeHtml } from '@/lib/email/escape-html';
import { runtimeAppUrlEnv } from '@/lib/app-url';

/**
 * SLA Breach Detection Cron
 *
 * Runs periodically (e.g., every 5-10 minutes) to:
 * 1. Check all open/in_progress tickets against their SLA policies
 * 2. Record new breaches in sla_breaches table
 * 3. Escalate existing breaches to higher levels
 * 4. Send in-app notifications and email alerts for breaches
 */
async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'sla-check' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1255): skip if another scheduler already ran it.
  const refusal = await refuseIfCronLockHeld('cron:sla-check', 1800);
  if (refusal) return refusal;

  try {
    const now = new Date();

    // #2229: never fetch unlimited rows — tickets are scanned in bounded,
    // deterministic batches and breach lookups are scoped to the batch only.
    const BATCH_SIZE = 200;

    let ticketsChecked = 0;
    let newBreaches = 0;
    let escalations = 0;
    let notified = 0;
    let unrecordedBreaches = 0;
    // #3315: the three ways this job can record a breach and reach nobody.
    // `breachesWithoutRecipient` is a ticket with no assignee at all; the other
    // two are recipient READS that came back empty and fail the run.
    let breachesWithoutRecipient = 0;
    let escalationsWithoutRecipient = 0;
    let assigneeRowsMissing = 0;

    // support_tickets, sla_policies, sla_breaches and notifications all enforce
    // plain tenant_isolation with no super-admin branch, so this job has to run
    // its body once per tenant — see lib/cron/tenant-scope.ts.
    const sweep = await sweepTenants('cron/sla-check', async (tenantId) => {
      // Fetch this tenant's active SLA policies, mapped tenantId+priority -> policy
      const policies = await db.query.slaPolicies.findMany({
        // 7 of `sla_policies`' 11 columns — every field the breach evaluator
        // reads. `is_active` is a WHERE predicate, never a value.
        columns: {
          id: true, tenantId: true, name: true, priority: true,
          responseTimeMinutes: true, resolutionTimeMinutes: true, escalationRules: true,
        },
        where: and(
          eq(slaPolicies.tenantId, tenantId),
          eq(slaPolicies.isActive, true),
        ),
      });

      const policyMap = new Map<string, typeof policies[0]>();
      for (const p of policies) {
        policyMap.set(`${p.tenantId}:${p.priority}`, p);
      }

      // #3741: sla_breaches.policy_id is a UUID (migration 0066) — a policy
      // NAME cannot be written there. A tenant with no configured policy still
      // needs a real row to link its breaches to; create one per priority once
      // per sweep and reuse it, so every recorded breach has a true FK value.
      const defaultPolicyIds = new Map<string, string>();
      const resolvePolicyId = async (tenantId: string, sla: SLADefinition): Promise<string | undefined> => {
        const configured = policyMap.get(`${tenantId}:${sla.priority}`);
        if (configured) return configured.id;
        const key = `${tenantId}:${sla.priority}`;
        const reused = defaultPolicyIds.get(key);
        if (reused) return reused;
        try {
          const [created] = await db.insert(slaPolicies).values({
            tenantId,
            name: sla.name,
            priority: sla.priority,
            responseTimeMinutes: sla.responseTimeMinutes,
            resolutionTimeMinutes: sla.resolutionTimeMinutes,
            escalationRules: [],
            isActive: true,
          }).returning({ id: slaPolicies.id });
          if (created?.id) defaultPolicyIds.set(key, created.id);
          return created?.id;
        } catch (err) {
          void logError({ error: err, context: 'cron/sla-check:default-policy-create' });
          return undefined;
        }
      };

      // Bounded keyset-ish scan: ordered by id, one batch at a time, so the
      // job cannot time out as the ticket table grows (#2229).
      let lastId: string | null = null;
      for (;;) {
        const batchConditions = [
          eq(supportTickets.tenantId, tenantId),
          isNull(supportTickets.deletedAt),
          sql`${supportTickets.status} IN ('open', 'in_progress')`,
        ];
        if (lastId !== null) {
          batchConditions.push(gt(supportTickets.id, lastId));
        }

        const openTickets = await db.select({
          id: supportTickets.id,
          tenantId: supportTickets.tenantId,
          subject: supportTickets.subject,
          priority: supportTickets.priority,
          assignedTo: supportTickets.assignedTo,
          createdAt: supportTickets.createdAt,
          firstResponseAt: supportTickets.firstResponseAt,
          resolvedAt: supportTickets.resolvedAt,
          status: supportTickets.status,
        })
        .from(supportTickets)
        .where(and(...batchConditions))
        .orderBy(supportTickets.id)
        .limit(BATCH_SIZE);

        ticketsChecked += openTickets.length;
        if (openTickets.length === 0) break;
        lastId = openTickets[openTickets.length - 1]!.id;

        // Fetch existing breaches for THIS BATCH only — bounded (#2229) —
        // to avoid duplicates and track escalation.
        const batchTicketIds = openTickets.map((t) => t.id);
        const existingBreaches = await db.select({
          id: slaBreaches.id,
          tenantId: slaBreaches.tenantId,
          entityType: slaBreaches.entityType,
          entityId: slaBreaches.entityId,
          breachType: slaBreaches.breachType,
          escalationLevel: slaBreaches.escalationLevel,
          resolvedAt: slaBreaches.resolvedAt,
        })
        .from(slaBreaches)
        .where(and(
          eq(slaBreaches.tenantId, tenantId),
          eq(slaBreaches.entityType, 'ticket'),
          inArray(slaBreaches.entityId, batchTicketIds),
        ));

        // Index existing breaches by ticketId+breachType
        const breachIndex = new Map<string, typeof existingBreaches[0]>();
        for (const b of existingBreaches) {
          if (!b.resolvedAt) {
            breachIndex.set(`${b.entityId}:${b.breachType}`, b);
          }
        }

        for (const ticket of openTickets) {
          // Resolve SLA policy: use assigned policy, or fall back to priority defaults
          const policy = policyMap.get(`${ticket.tenantId}:${ticket.priority}`);
          const sla: SLADefinition = policy ? {
            name: policy.name,
            priority: policy.priority as SLADefinition['priority'],
            responseTimeMinutes: policy.responseTimeMinutes,
            resolutionTimeMinutes: policy.resolutionTimeMinutes,
            escalationRules: (policy.escalationRules as SLADefinition['escalationRules']) ?? [],
          } : {
            name: `default-${ticket.priority}`,
            priority: (ticket.priority as SLADefinition['priority']) || 'medium',
            responseTimeMinutes: DEFAULT_SLA_TIMES[ticket.priority]?.response ?? DEFAULT_SLA_TIMES['medium']!.response,
            resolutionTimeMinutes: DEFAULT_SLA_TIMES[ticket.priority]?.resolution ?? DEFAULT_SLA_TIMES['medium']!.resolution,
            escalationRules: [],
          };

          // #3741: resolve the REAL policy id before attempting the insert —
          // sla.name is a human label, not a valid policy_id.
          const policyId = await resolvePolicyId(ticket.tenantId, sla);

          const result = checkSLABreach(sla, ticket.createdAt, ticket.firstResponseAt, ticket.resolvedAt, now);

          if (!result.breached) continue;

          const existingBreach = breachIndex.get(`${ticket.id}:${result.breachType}`);

          if (existingBreach) {
            // Check if escalation level increased
            if (result.escalationLevel > (existingBreach.escalationLevel ?? 0)) {
              // #2229: only notify when the escalation was actually recorded —
              // a failed update must not produce a phantom notification.
              let escalated = false;
              try {
                await db.update(slaBreaches)
                  .set({ escalationLevel: result.escalationLevel })
                  .where(eq(slaBreaches.id, existingBreach.id));
                escalated = true;
              } catch (err) {
                void logError({ error: err, context: 'cron/sla-check:escalation-update' });
              }
              if (!escalated) {
                unrecordedBreaches++;
                continue;
              }

              // Send escalation notification
              const escalation = await sendEscalationNotification(ticket, result.breachType!, result.escalationLevel, result.minutesOverdue);
              escalations++;
              // #3315: `notified` means "someone was actually told".
              if (escalation.recipients > 0) notified++;
              else escalationsWithoutRecipient++;
            }
          } else {
            // New breach — record it FIRST; notify only if the insert succeeded
            // (#2229: previously the insert's `.catch(logError)` swallowed the
            // failure while sendBreachNotification still ran, notifying users
            // of a breach that was never recorded).
            let recorded = false;
            try {
              await db.insert(slaBreaches).values({
                tenantId: ticket.tenantId,
                // #3741: a real UUID from sla_policies, never the label.
                policyId: policyId!,
                entityType: 'ticket',
                entityId: ticket.id,
                breachType: result.breachType!,
                breachedAt: new Date(now.getTime() - result.minutesOverdue * 60 * 1000),
                escalationLevel: result.escalationLevel,
                notifiedUsers: [],
              });
              recorded = true;
            } catch (err) {
              void logError({ error: err, context: 'cron/sla-check:breach-insert' });
            }
            if (!recorded) {
              unrecordedBreaches++;
              continue;
            }

            // Send breach notification (only after a successful record)
            const breach = await sendBreachNotification(ticket, result.breachType!, result.minutesOverdue, result.escalationLevel);
            newBreaches++;
            // #3315: `notified` counts the breaches that actually reached someone.
            if (breach.recipients > 0) notified++;
            else breachesWithoutRecipient++;
            if (breach.assigneeRowMissing) assigneeRowsMissing++;
          }
        }

        if (openTickets.length < BATCH_SIZE) break;
      }
    });

    return NextResponse.json({
      // #3315: a recipient READ that came back empty fails the run — the breach
      // is recorded and escalated in the database while nobody hears about it.
      // `breaches_without_recipient` (a ticket with no assignee) is reported but
      // does not flip `ok`: no read happened, so it is a data gap on the ticket,
      // not a broken notification path.
      // #3741: a breach that could not be RECORDED is a failed run even when
      // the sweep itself visited every tenant — otherwise the health monitor
      // sees green while no SLA enforcement data exists.
      ok: sweep.failed.length === 0 && escalationsWithoutRecipient === 0 &&
        assigneeRowsMissing === 0 && unrecordedBreaches === 0,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
      tickets_checked: ticketsChecked,
      new_breaches: newBreaches,
      escalations,
      notified,
      unrecorded_breaches: unrecordedBreaches,
      breaches_without_recipient: breachesWithoutRecipient,
      escalations_without_recipient: escalationsWithoutRecipient,
      assignee_rows_missing: assigneeRowsMissing,
    });

  } catch (err: unknown) {
    void logError({ error: err, context: 'cron/sla-check' });
    return apiError(err);
  }
}

/**
 * #3315: what a notification helper actually achieved. `recipients` is how many
 * people were told, so the caller can tell "notified" apart from "silently
 * nobody". `assigneeRowMissing` separates the two failures `if (user?.email)`
 * used to conflate: an assignee with no row in `users` at all (a broken
 * reference the email leg can never resolve) versus an assignee who simply has
 * no email address on file (the in-app notification still reached them).
 */
type NoticeResult = { recipients: number; assigneeRowMissing: boolean };

async function sendBreachNotification(
  ticket: { id: string; tenantId: string; subject: string; priority: string; assignedTo: string | null },
  breachType: string,
  minutesOverdue: number,
  escalationLevel: number,
): Promise<NoticeResult> {
  const severity = ticket.priority === 'urgent' || ticket.priority === 'high' ? 'high' : 'medium';
  const breachLabel = breachType === 'response' ? 'first response' : 'resolution';

  // Notify assigned user
  if (ticket.assignedTo) {
    await createNotification({
      userId: ticket.assignedTo,
      tenantId: ticket.tenantId,
      type: 'sla_breach',
      title: `SLA breach: ${breachLabel} overdue by ${minutesOverdue}min`,
      body: `Ticket "${ticket.subject}" (${ticket.priority}) has exceeded its ${breachLabel} SLA.`,
      entity_type: 'ticket',
      entity_id: ticket.id,
      metadata: { breach_type: breachType, minutes_overdue: minutesOverdue, escalation_level: escalationLevel },
    }).catch((err) => logError({ error: err, context: 'async-catch:sla-notify' }));
  }
  const recipients = ticket.assignedTo ? 1 : 0;
  let assigneeRowMissing = false;

  // Escalation level 2+ sends email to assigned user
  if (escalationLevel >= 2 && ticket.assignedTo) {
    const [user] = await db.select({ email: users.email, fullName: users.fullName })
      .from(users)
      .where(eq(users.id, ticket.assignedTo))
      .limit(1);

    if (!user) {
      // The ticket points at a user id that has no row in `users`. That is not
      // "this person has no email address" — it is a reference this job can
      // never notify through, and it has to be reported (#3315).
      assigneeRowMissing = true;
      void logError({
        error: new Error(`SLA escalation L${escalationLevel}: assigned user ${ticket.assignedTo} has no row in users`),
        context: 'cron/sla-check:assignee-row-missing',
      });
    } else if (user.email) {
      // #3045: sendEmail resolves {success:false} — the .catch() could never
      // fire, so escalation emails rejected by the provider were invisible.
      const emailResult = await sendEmail({
        to: user.email,
        subject: `[SLA ${severity}] ${breachLabel} overdue: ${ticket.subject}`,
        html: renderEmailLayout({ title: `SLA ${breachLabel} overdue: ${ticket.subject}`, bodyHtml: `<div style="max-width:600px;margin:0 auto;padding:32px">
          <h3 style="color:#dc2626">SLA ${breachLabel} breach</h3>
          <p><strong>Ticket:</strong> ${escapeHtml(String(ticket.subject))}</p>
          <p><strong>Priority:</strong> ${escapeHtml(String(ticket.priority))}</p>
          <p><strong>Overdue by:</strong> ${minutesOverdue} minutes</p>
          <p><strong>Escalation level:</strong> ${escalationLevel}</p>
          <a href="${runtimeAppUrlEnv() ?? ''}/tenant/support" style="display:inline-block;background:#7c3aed;color:#fff;padding:10px 24px;border-radius:8px;text-decoration:none;font-weight:600;margin-top:16px">View Ticket →</a>
        </div>` }),
      });
      if (!emailResult.success) void logError({ error: new Error(`SLA escalation email rejected: ${emailResult.error ?? 'provider failure'}`), context: 'cron/sla-check escalation email' });
    }
    // A user row with no email address is a configuration gap, not a broken
    // reference: the in-app notification above already reached them.
  }

  return { recipients, assigneeRowMissing };
}

async function sendEscalationNotification(
  ticket: { id: string; tenantId: string; subject: string; priority: string; assignedTo: string | null },
  breachType: string,
  escalationLevel: number,
  minutesOverdue: number,
): Promise<NoticeResult> {
  const breachLabel = breachType === 'response' ? 'first response' : 'resolution';

  // Find tenant admins/managers to notify on escalation
  const admins = await db.select({ userId: tenantMembers.userId })
    .from(tenantMembers)
    .where(and(
      eq(tenantMembers.tenantId, ticket.tenantId),
      eq(tenantMembers.status, 'active'),
      sql`${tenantMembers.roleSlug} IN ('owner', 'admin')`,
    ));

  for (const admin of admins) {
    await createNotification({
      userId: admin.userId,
      tenantId: ticket.tenantId,
      type: 'sla_escalation',
      title: `SLA escalation (L${escalationLevel}): ${ticket.subject}`,
      body: `${breachLabel} overdue by ${minutesOverdue}min — ticket requires immediate attention.`,
      entity_type: 'ticket',
      entity_id: ticket.id,
      metadata: { breach_type: breachType, minutes_overdue: minutesOverdue, escalation_level: escalationLevel },
    }).catch((err) => logError({ error: err, context: 'async-catch:sla-escalation-notify' }));
  }

  // #3315: the read came back with no owner/admin to tell, so this escalation is
  // recorded and escalated in the database while nobody hears about it. Say so —
  // `notified` no longer covers it.
  if (admins.length === 0) {
    void logError({
      error: new Error(`SLA escalation L${escalationLevel} on ticket ${ticket.id} had no admin recipient`),
      context: 'cron/sla-check:escalation-recipients',
    });
  }

  return { recipients: admins.length, assigneeRowMissing: false };
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('sla-check', cronRouteHandler);
