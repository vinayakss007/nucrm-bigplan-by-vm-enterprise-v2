/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { verifyCronSecret } from '@/lib/auth/cron';
import { createEmailTracking, addTracking, recordEmailMessageId } from '@/lib/email/tracking';
import { logError } from '@/lib/errors-server';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { sequenceEnrollments, tasks, sequenceStepLogs, emailTemplates } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { sendEmail } from '@/lib/email/service';
import { acquireLock, releaseLock } from '@/lib/cache';
import { instrumentCronRun, cronLockRefusalResponse } from '@/lib/cron/cron-lock';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import {
  activeStepWhere,
  buildSequenceEmailPayload,
  cancelEnrollmentForMissingContact,
  contactLookupSql,
  dueEnrollmentClaimSql,
  dueEnrollmentsSql,
  finalizeStepLog,
  type ClaimOutcome,
  type DueEnrollment,
  type StepLogOutcome,
} from '@/lib/cron/sequence-steps';
import { toTimestampDate } from '@/lib/cron/raw-timestamp';
import { logger } from '@/lib/logger';
import { apiFail } from '@/lib/api/api-envelope';
import { buildSequenceWhatsAppPayload, claimStepLog, confirmStepSend } from '@/lib/cron/sequence-send';
import { sendWhatsAppTextViaIntegration } from '@/lib/automation/send-channels';
import { isWithinSendWindow, nextSendWindowStart, readSendWindow } from '@/lib/cron/send-window';
import { chooseAbVariant, readAbVariants, readGotoStep } from '@/lib/cron/sequence-branch';
import { runtimeAppUrlEnv } from '@/lib/app-url';

const SEQUENCE_LOCK_KEY = 'cron:process-sequences';
const SEQUENCE_LOCK_TTL = 120; // 2 minutes

async function cronRouteHandler(req: NextRequest) {
  if (!await verifyCronSecret(req, { job: 'process-sequences' }))
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });

  // Acquire distributed lock to prevent concurrent cron runs
  const lock = await acquireLock(SEQUENCE_LOCK_KEY, SEQUENCE_LOCK_TTL);
  if (!lock.acquired) {
    return cronLockRefusalResponse(SEQUENCE_LOCK_KEY);
  }

  try {
    let processed = 0;
    let emailsRejected = 0;
    // Enrollments whose processing threw and were rescheduled. They used to be
    // invisible: the catch pushed nextStepAt +1h and the response still said ok.
    let failedEnrollments = 0;

    // sequence_enrollments, sequence_steps, sequence_step_logs and tasks enforce
    // plain tenant_isolation with no super-admin branch, so this job has to run
    // its body once per tenant — see lib/cron/tenant-scope.ts.
    const sweep = await sweepTenants('cron/process-sequences', async (tenantId) => {
      // Phase 1: Acquire locks and collect enrollment data in a short transaction.
      // This releases the row locks quickly, then we process each enrollment
      // in its own independent transaction so that a single failure does not
      // poison the entire batch.
      const { dueEnrollments, stepMap } = await db.transaction(async (tx) => {
        // Fetch enrollments that are due (with FOR UPDATE SKIP LOCKED for idempotency)
        // #2392: the sweep itself is the lifecycle filter — see dueEnrollmentsSql.
        const dueEnrollmentRows = await tx.execute(dueEnrollmentsSql(tenantId));

        if (dueEnrollmentRows.rows.length === 0) {
          return { dueEnrollments: [] as DueEnrollment[], stepMap: new Map<string, never>() };
        }

        // Batch-fetch all associated contacts in a single IN query (fixes N+1)
        const contactIds = [...new Set(
          dueEnrollmentRows.rows.map(r => (r as Record<string, unknown>).contact_id as string)
        )];
        const contactRows = await tx.execute(contactLookupSql(tenantId, contactIds));
        const cMap = new Map<string, { email: string | null; phone: string | null; doNotContact: boolean; unsubscribed: boolean; firstName: string | null; lastName: string | null }>();
        for (const cr of contactRows.rows) {
          const c = cr as Record<string, unknown>;
          cMap.set(c.id as string, {
            email: c.email as string | null,
            phone: c.phone as string | null,
            doNotContact: c.do_not_contact as boolean,
            unsubscribed: c.unsubscribed as boolean,
            firstName: (c.first_name as string | null) ?? null,
            lastName: (c.last_name as string | null) ?? null,
          });
        }

        const enrollments: DueEnrollment[] = [];

        for (const row of dueEnrollmentRows.rows) {
          const r = row as Record<string, unknown>;
          enrollments.push({
            id: r.id as string,
            tenantId: r.tenant_id as string,
            sequenceId: r.sequence_id as string,
            contactId: r.contact_id as string,
            currentStep: r.current_step as number,
            // #4887: raw-SQL rows are untyped; a string here crashed the
            // driver's toISOString() when the claim log was inserted.
            nextStepAt: toTimestampDate(r.next_step_at),
            status: r.status as string,
            contact: cMap.get(r.contact_id as string) ?? null,
            sendWindow: readSendWindow(r.sequence_metadata),
            metadata: (r.metadata as Record<string, unknown> | null) ?? null,
          });
        }

        // Batch-fetch all steps upfront to avoid N+1 queries
        const uniqueSequenceIds = [...new Set(enrollments.map(e => e.sequenceId))];
        const allSteps = await tx.query.sequenceSteps.findMany({
          // 8 of `sequence_steps`' 17 columns: exactly what `SequenceStepRow`
          // (lib/cron/sequence-steps.ts) is allowed to read. `delay_*`,
          // `metadata` and the lifecycle columns are either WHERE-only or never
          // touched; `template_id` is read so a template-only step is not sent
          // empty.
          columns: {
            id: true, sequenceId: true, stepNumber: true, stepType: true,
            subject: true, body: true, content: true, templateId: true, metadata: true,
          },
          where: activeStepWhere(tenantId, uniqueSequenceIds),
        });
        // Build lookup map: sequenceId:stepNumber -> step
        const sMap = new Map<string, typeof allSteps[number]>();
        for (const step of allSteps) {
          sMap.set(`${step.sequenceId}:${step.stepNumber}`, step);
        }

        // #4759: a step due outside the sequence's send window is deferred to
        // the next opening instead of being sent (or failed) at 3 AM.
        const now = new Date();
        const runnable: DueEnrollment[] = [];
        for (const enrollment of enrollments) {
          if (!enrollment.sendWindow || isWithinSendWindow(now, enrollment.sendWindow)) {
            runnable.push(enrollment);
            continue;
          }
          await tx.update(sequenceEnrollments)
            .set({ nextStepAt: nextSendWindowStart(now, enrollment.sendWindow), updatedAt: now })
            .where(and(eq(sequenceEnrollments.id, enrollment.id), eq(sequenceEnrollments.tenantId, tenantId)));
        }

        return { dueEnrollments: runnable, stepMap: sMap };
      });

      if (dueEnrollments.length === 0) return;

      // Phase 2: claim → commit → send → confirm, one enrollment at a time.
      //
      // #2223: SMTP must never run inside a DB transaction. The claim tx does
      // every DB write — including flipping the step log 'pending' → 'sending'
      // (the durable claim) — and returns the message to send. Only after that
      // tx commits do we touch the mail server, then a second short tx confirms
      // 'sent' + advances, or on failure reverts to 'pending' for retry.
      // If the process dies between commit and confirm, the log is left
      // 'sending' and the next run finalizes it WITHOUT resending
      // (at-most-once: a duplicate email is worse than one missed).
      for (const enrollment of dueEnrollments) {
        try {
          const claim = await db.transaction(async (tx): Promise<ClaimOutcome> => {
            // Re-confirm the enrollment is still active (guards against race after lock release)
            // #2392: the window between the sweep and this tx is exactly when an
            // archive/delete/un-enroll lands, so the re-check has to apply the
            // same lifecycle filters the sweep does.
            const [current] = await tx.execute(dueEnrollmentClaimSql(enrollment.id, tenantId))
              .then(r => r.rows as Array<Record<string, unknown>>);

            if (!current) return { kind: 'noop' }; // Already processed or paused by another instance

            // Lookup the current step from pre-fetched map
            const step = stepMap.get(`${enrollment.sequenceId}:${enrollment.currentStep}`);

            if (!step) {
              // No more steps or current step is inactive, mark as completed
              await tx.update(sequenceEnrollments)
                .set({
                  status: 'completed',
                  completedAt: new Date(),
                  updatedAt: new Date()
                })
                .where(and(eq(sequenceEnrollments.id, enrollment.id), eq(sequenceEnrollments.tenantId, tenantId)));
              return { kind: 'noop' };
            }

            // #2392: no contact row means the contact was deleted (or was never
            // in this tenant). Marking the step executed would advance the
            // enrollment through the remaining steps one cron tick at a time
            // and end it 'completed' — a dead contact reported as fully
            // sequenced. Cancel it instead, so nothing downstream re-queues it.
            if (!enrollment.contact && step.stepType === 'email') {
              await cancelEnrollmentForMissingContact(tx, tenantId, enrollment, step);
              return { kind: 'processed' };
            }

            const channel = step.stepType === 'email'
              ? (enrollment.contact?.email
                  && !enrollment.contact?.doNotContact
                  // Unsubscribe sets both flags, but an imported or hand-edited
                  // contact can carry only `unsubscribed`; mailing them is a
                  // compliance breach, so both are gated here.
                  && !enrollment.contact?.unsubscribed
                  ? 'email' : null)
              : step.stepType === 'whatsapp'
                ? (enrollment.contact?.phone && !enrollment.contact?.doNotContact ? 'whatsapp' : null)
                : null;

            if (channel) {
              // Durable claim (pending -> sending) shared by every network
              // channel; a stale 'sending' row is finalized without a resend.
              const claim = await claimStepLog(tx, tenantId, enrollment, step);
              if (claim.kind === 'recovered') return { kind: 'processed' };
              if (claim.kind === 'noop') return { kind: 'noop' };

              // #4759: deterministic A/B pick; the assignment is stored on the
              // enrollment so a report does not have to re-derive it.
              const variant = chooseAbVariant(readAbVariants(step.metadata), `${enrollment.id}:${step.id}`);
              if (variant) {
                const ab = {
                  ...(((enrollment.metadata ?? {})['ab'] as Record<string, string> | undefined) ?? {}),
                  [step.id]: variant.key,
                };
                await tx.update(sequenceEnrollments)
                  .set({ metadata: { ...(enrollment.metadata ?? {}), ab }, updatedAt: new Date() })
                  .where(and(eq(sequenceEnrollments.id, enrollment.id), eq(sequenceEnrollments.tenantId, tenantId)));
              }

              // A step that only names a template has no copy of its own;
              // resolve it (tenant-scoped) so the send is not empty.
              let template: { subject: string; bodyHtml: string } | undefined;
              if (step.stepType === 'email' && !step.body && !step.content && step.templateId) {
                const [tpl] = await tx.select({
                  subject: emailTemplates.subject,
                  bodyHtml: emailTemplates.bodyHtml,
                })
                  .from(emailTemplates)
                  .where(and(
                    eq(emailTemplates.id, step.templateId),
                    eq(emailTemplates.tenantId, tenantId),
                    isNull(emailTemplates.deletedAt),
                  ))
                  .limit(1);
                template = tpl;
              }
              const sendVariant = (variant || template)
                ? {
                    subject: variant?.subject ?? (step.subject ? undefined : template?.subject),
                    body: variant?.body ?? template?.bodyHtml,
                  }
                : undefined;

              return channel === 'email'
                ? { kind: 'send_email', message: buildSequenceEmailPayload(enrollment, step, sendVariant) }
                : { kind: 'send_whatsapp', message: buildSequenceWhatsAppPayload(enrollment, step, variant ?? undefined) };
            }


            // Non-SMTP step types (task inserts, DNC skips, email steps with
            // no address) run fully inside this tx — no network I/O at all.
            //
            // #2795: the outcome is stated per step type instead of defaulting
            // to success. It used to open `let success = true` and only ever
            // lower it, so any type this cron does not run — `delay`, or an
            // `email` step whose contact has no address, both of which fall
            // through every branch below — inherited the record of a step that
            // did run, and `finalizeStepLog` wrote `sent` for a nothing. The
            // CHECK on `sequence_steps.step_type`
            // (drizzle/migrations/0050_data_validation_checks.sql:121-122) also
            // allows `whatsapp`, which has no branch either: it now fails
            // loudly instead of reporting a send.
            let outcome: StepLogOutcome = 'failed';
            let errorMessage: string | null =
              `Sequence step type "${step.stepType}" has no handler in cron/process-sequences`;

            const optOutReason = step.stepType === 'email' && enrollment.contact?.unsubscribed
              ? 'unsubscribed'
              : (step.stepType === 'email' || step.stepType === 'whatsapp') && enrollment.contact?.doNotContact
                ? 'doNotContact'
                : null;
            if (optOutReason) {
              // Contact opted out - skip this step and log it
              logger.info(`[Sequence Processor] Skipping ${step.stepType} step for enrollment ${enrollment.id}: contact ${enrollment.contactId} has ${optOutReason}=true`);
              await tx.update(sequenceStepLogs)
                .set({
                  status: 'skipped',
                  executedAt: new Date(),
                  errorMessage: `Contact has ${optOutReason} flag set - ${step.stepType} step skipped`,
                  updatedAt: new Date()
                })
                .where(and(
                  eq(sequenceStepLogs.enrollmentId, enrollment.id),
                  eq(sequenceStepLogs.stepId, step.id),
                  eq(sequenceStepLogs.status, 'pending'),
                  eq(sequenceStepLogs.tenantId, tenantId)
                ));
              outcome = 'skipped';
              errorMessage = `Contact has ${optOutReason} flag set - ${step.stepType} step skipped`;
              // Do not mark as failed - continue to advance to next step
            } else if (step.stepType === 'delay') {
              // A delay step exists only to hold the enrollment, and the wait
              // was already applied when this step was scheduled. Nothing was
              // sent, so nothing is recorded as sent (#2795).
              outcome = 'skipped';
              errorMessage = 'Delay step — the enrollment waited here; nothing to send';
            } else if (step.stepType === 'task') {
              try {
                await tx.insert(tasks).values({
                  tenantId: enrollment.tenantId,
                  title: step.subject || 'Follow up',
                  description: step.body || step.content || '',
                  contactId: enrollment.contactId,
                  priority: 'medium',
                  completed: false,
                });
                outcome = 'sent';
                errorMessage = null;

              } catch (err) {
                outcome = 'failed';
                errorMessage = err instanceof Error ? err.message : String(err);
              }
            } else if (step.stepType === 'email') {
              // Past the channel gate above, an email step reaching here means
              // the contact has no address on file: nothing left to dispatch,
              // so it is a skip, not a send (#2795).
              outcome = 'skipped';
              errorMessage = 'Contact has no email address - email step skipped';
            } else if (step.stepType === 'whatsapp') {
              outcome = 'skipped';
              errorMessage = 'Contact has no WhatsApp number - step skipped';
            }

            const didProcess = await finalizeStepLog(tx, tenantId, enrollment, step, outcome, errorMessage, readGotoStep(step.metadata) ?? undefined);
            return { kind: didProcess ? 'processed' : 'noop' };
          });

          if (claim.kind === 'processed') {
            processed++;
            continue;
          }
          if (claim.kind === 'noop') continue;

          // ── The claim tx has COMMITTED — provider I/O is now safe (#2223) ──
          if (claim.kind === 'send_whatsapp') {
            let success = true;
            let errorMessage: string | null = null;

            try {
              const sent = await sendWhatsAppTextViaIntegration({
                tenantId: enrollment.tenantId,
                to: claim.message.to,
                body: claim.message.bodyText,
              });
              if (!sent.success) {
                success = false;
                errorMessage = sent.error ?? 'WhatsApp provider rejected the send';
              }
            } catch (err) {
              success = false;
              errorMessage = err instanceof Error ? err.message : String(err);
            }
            // Same counter as email: it counts rejected sends on any channel.
            if (!success) emailsRejected++;

            try {
              await db.transaction((tx) =>
                confirmStepSend(tx, tenantId, enrollment, claim.message.stepId, success, errorMessage, claim.message.branchStep));
            } catch (err) {
              void logError({ error: err, context: 'cron/process-sequences whatsapp-confirm', metadata: { enrollmentId: enrollment.id } });
            }

            if (success) processed++;
            continue;
          }

          const message = claim.message;
          const APP_URL = runtimeAppUrlEnv() || '';
          let success = true;
          let errorMessage: string | null = null;

          try {
            const trackId = await createEmailTracking({
              tenantId: enrollment.tenantId,
              contactId: enrollment.contactId,
              recipient: message.to,
              subject: message.subject,
              bodyText: message.bodyText,
              sequenceEnrollmentId: enrollment.id,
            });

            const trackedHtml = trackId ? addTracking(message.html, trackId, APP_URL) : message.html;

            const sent = await sendEmail({
              to: message.to,
              subject: message.subject,
              html: trackedHtml,
              text: message.text,
              contactId: enrollment.contactId, // RFC 8058 List-Unsubscribe + one-click (Gmail/Yahoo bulk-sender rule)
            });

            // #2422: sendEmail reports a provider rejection as
            // { success: false } and does NOT throw, so this try/catch never
            // saw it — a Resend 4xx/5xx was finalised as 'sent', the step log
            // said delivered and the enrollment advanced to the next step.
            if (!sent.success) {
              success = false;
              errorMessage = sent.error ?? 'email provider rejected the send';
            } else if (trackId && sent.messageId) {
              // #2406: the Resend webhook carries no tenant, and the only record
              // that ties a delivery-status event to a workspace is this row.
              // Linking the provider message id is what makes a bounce
              // attributable to the exact contact instead of every holder of the
              // address. A failure here costs only precision (the webhook falls
              // back to unique-mailer attribution), so it must not mark a
              // delivered email as failed.
              try {
                await recordEmailMessageId(trackId, sent.messageId);
              } catch (linkErr) {
                await logError({
                  error: linkErr,
                  context: 'process-sequences:message-id-link',
                  tenantId: enrollment.tenantId,
                });
              }
            }

          } catch (err) {
            success = false;
            errorMessage = err instanceof Error ? err.message : String(err);
          }
          if (!success) emailsRejected++;

          // Phase 3: confirm or revert in a second short transaction. If this
          // tx fails after a successful send, the log stays 'sending' and the
          // recovery branch above finalizes it next run without resending.
          try {
            await db.transaction((tx) =>
              confirmStepSend(tx, tenantId, enrollment, message.stepId, success, errorMessage, message.branchStep));
          } catch (err) {
            void logError({ error: err, context: 'cron/process-sequences send-confirm', metadata: { enrollmentId: enrollment.id } });
            // Best-effort revert so a failed send does not linger as
            // 'sending' (the recovery branch would otherwise finalize it as
            // sent and the message would be lost).
            if (!success) {
              await db.update(sequenceStepLogs)
                .set({ status: 'pending', errorMessage, updatedAt: new Date() })
                .where(and(
                  eq(sequenceStepLogs.enrollmentId, enrollment.id),
                  eq(sequenceStepLogs.stepId, message.stepId),
                  eq(sequenceStepLogs.status, 'sending'),
                  eq(sequenceStepLogs.tenantId, tenantId)
                ))
                .catch((e) => logError({ error: e, context: 'cron/process-sequences revert-claim' }));
            }
          }


          if (success) processed++;

        } catch (err) {
          void logError({ error: err, context: 'cron/process-sequences enrollment', metadata: { enrollmentId: enrollment.id } });
          failedEnrollments++;
          // Reschedule for 1 hour later in a separate statement (outside the failed tx)
          await db.update(sequenceEnrollments)
            .set({ nextStepAt: new Date(Date.now() + 3600000), updatedAt: new Date() })
            .where(and(
              eq(sequenceEnrollments.id, enrollment.id),
              eq(sequenceEnrollments.status, 'active'),
              eq(sequenceEnrollments.tenantId, tenantId)
            ))
            .catch((e) => logError({ error: e, context: 'cron/process-sequences async side-effect' }));
        }
      }
    });

    return NextResponse.json({
      ok: sweep.failed.length === 0 && emailsRejected === 0 && failedEnrollments === 0,
      emails_rejected: emailsRejected,
      failed_enrollments: failedEnrollments,
      processed,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
    });

  } catch (err) {
    void logError({ error: err, context: 'cron/process-sequences fatal' });
    return apiError(err);
  } finally {
    await releaseLock(SEQUENCE_LOCK_KEY, lock.value);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('process-sequences', cronRouteHandler);
