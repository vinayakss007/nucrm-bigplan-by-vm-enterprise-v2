/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Shared step helpers for the process-sequences cron (#2223).
 *
 * The cron uses a claim → commit → send → confirm flow: the claim transaction
 * performs every DB write (including flipping the step log 'pending' →
 * 'sending') and returns the built email message; SMTP only runs AFTER that
 * transaction commits, so a slow/failing mail server can never hold a DB
 * transaction (or row locks) open, and an abort can never roll back the state
 * of an email that already left. These helpers do the DB-side work and are
 * deliberately free of any network I/O.
 */
import { db } from '@/drizzle/db';
import { sanitizeHTMLServer } from '@/lib/sanitize';
import { sequenceEnrollments, sequenceSteps, sequenceStepLogs } from '@/drizzle/schema';
import { eq, and, inArray, sql } from 'drizzle-orm';
import { generateUnsubscribeToken } from '@/lib/email/unsubscribe-token';
import type { SendWindow } from './send-window';
import { readGotoStep } from './sequence-branch';

export type DueEnrollment = {
  id: string;
  tenantId: string;
  sequenceId: string;
  contactId: string;
  currentStep: number;
  nextStepAt: Date;
  status: string;
  contact: { email: string | null; phone: string | null; doNotContact: boolean; unsubscribed?: boolean; firstName: string | null; lastName: string | null } | null;
  /** Optional delivery window from `sequences.metadata.send_window` (#4759). */
  sendWindow: SendWindow | null;
  /** Enrollment metadata; A/B attribution is written here (#4759). */
  metadata: Record<string, unknown> | null;
};

/**
 * The step columns the sequence cron actually reads — a `Pick`, not the whole
 * `$inferSelect`, so `findMany({ columns: … })` in `app/api/cron/process-sequences`
 * has to name this same set and a new `step.foo` read fails to compile until the
 * projection grows to match it. (#2459: this sweep runs on the cron secret, not a
 * session, so its row reads are on the anonymous surface.)
 */
export type SequenceStepRow = Pick<
  typeof sequenceSteps.$inferSelect,
  'id' | 'sequenceId' | 'stepNumber' | 'stepType' | 'subject' | 'body' | 'content' | 'metadata' | 'templateId'
>;
export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * How long a step asks to be waited on, in ms — every delay column it carries.
 *
 * `sequence_steps` has three (`drizzle/schema/marketing.ts:41-43`) and the two
 * step-writing routes fill them differently: `POST /api/tenant/sequences`
 * (`app/api/tenant/sequences/route.ts:107-109`) flattens the caller's
 * `delay_minutes` into the hours/minutes pair and pins `delayDays: 0`, while the
 * update route (`PATCH /api/tenant/sequences/[id]`,
 * `app/api/tenant/sequences/[id]/route.ts:154-156`) writes all three. So a reader
 * that sums a subset is correct for one writer and silently wrong for the other —
 * which is exactly #2772: the enroll route read only `delay_days`, so the first
 * step of every POST-created sequence was due at `now` and the cron dispatched it
 * on the next tick, whatever delay was asked for.
 *
 * Both schedulers call this so they cannot drift again.
 */
export function stepDelayMs(step: {
  delayDays?: number | null;
  delayHours?: number | null;
  delayMinutes?: number | null;
}): number {
  return (step.delayDays ?? 0) * 86_400_000
    + (step.delayHours ?? 0) * 3_600_000
    + (step.delayMinutes ?? 0) * 60_000;
}

/**
 * Cancel every open enrollment matching `filter` and drop the step logs still
 * waiting on them (#2392).
 *
 * Deleting a sequence or a contact leaves `sequence_enrollments` rows at
 * `status='active'` and their `sequence_step_logs` at `status='pending'`, so
 * without this the next cron pass would keep emailing a dead contact. Callers
 * run it inside their own tombstone transaction so the cancel commits with the
 * delete or not at all.
 *
 * The log update is scoped through `sequence_enrollments` rather than by
 * `step_id` alone: a step can belong to a second, still-live enrollment, and
 * cancelling that enrollment's pending log would silently swallow a real send.
 *
 * `contactIds` is the plural because a tombstone is not always one row: the
 * bulk delete, the merge and the GDPR erasure each remove many contacts in one
 * statement, and `tests/unit/sequence-cancel-delete-paths-2392.test.ts` scans
 * the source for anyone who sets `contacts.deleted_at` or `sequences.deleted_at`
 * and requires a cancel on the same transaction handle. Five contact writers
 * plus the sequence route is more than anyone remembers by hand.
 */
export type EnrollmentCancelFilter = {
  contactId?: string;
  contactIds?: readonly string[];
  sequenceId?: string;
};

export async function cancelOpenEnrollments(
  tx: DbTransaction,
  tenantId: string,
  filter: EnrollmentCancelFilter,
): Promise<number> {
  // An empty filter would cancel every open drip in the tenant.
  if (!filter.contactId && !filter.contactIds && !filter.sequenceId) {
    throw new Error('cancelOpenEnrollments requires a contactId, contactIds or sequenceId');
  }
  // `inArray` renders `contact_id in ()` for an empty list, which Postgres
  // rejects as a syntax error rather than matching zero rows.
  if (filter.contactIds && filter.contactIds.length === 0) return 0;

  const cancelled = await tx.update(sequenceEnrollments)
    .set({ status: 'cancelled', completedAt: new Date(), updatedAt: new Date() })
    .where(and(
      eq(sequenceEnrollments.tenantId, tenantId),
      eq(sequenceEnrollments.status, 'active'),
      filter.contactId ? eq(sequenceEnrollments.contactId, filter.contactId) : undefined,
      filter.contactIds ? inArray(sequenceEnrollments.contactId, [...filter.contactIds]) : undefined,
      filter.sequenceId ? eq(sequenceEnrollments.sequenceId, filter.sequenceId) : undefined,
    ))
    .returning({ id: sequenceEnrollments.id });

  if (cancelled.length === 0) return 0;

  await tx.execute(sql`
    UPDATE sequence_step_logs l
    SET status = 'cancelled', "updated_at" = NOW()
    FROM sequence_enrollments e
    WHERE l.enrollment_id = e.id
      AND l.tenant_id = ${tenantId}::uuid
      AND l.status = 'pending'
      AND e.status = 'cancelled'
      AND e.id IN (${sql.join(cancelled.map(c => sql`${c.id}::uuid`), sql`, `)})
  `);

  return cancelled.length;
}

/**
 * Outcome of the per-enrollment claim transaction (#2223). 'send' carries the
 * fully-built message which MUST only be dispatched after the tx has committed.
 */
export type ClaimOutcome =
  | { kind: 'send_email'; message: PendingEmailSend }
  | { kind: 'send_whatsapp'; message: PendingWhatsAppSend }
  | { kind: 'processed' }
  | { kind: 'noop' };

export type PendingEmailSend = {
  stepId: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  bodyText: string;
  /** Branch target from the step's metadata (#4759). */
  branchStep?: number;
};

/** A WhatsApp send waiting on the claim tx to commit (#4759). */
export type PendingWhatsAppSend = {
  stepId: string;
  to: string;
  bodyText: string;
  /** Branch target from the step's metadata (#4759). */
  branchStep?: number;
};

/**
 * The due-enrollment sweep (#2392). Exported, and taken verbatim by the cron,
 * so a test can render it and — more importantly — execute it against a real
 * database: `status = 'active'` on the enrollment alone lets a drip keep
 * sending after its sequence has been deleted or archived/paused, because
 * deleting a sequence leaves its enrollment rows `active`.
 *
 * The `sequences` join is what closes that: `s.deleted_at IS NULL` drops
 * tombstoned sequences and `s.status = 'active'` is deny-by-default, so a
 * paused, archived or draft sequence — or a status value added to
 * `chk_sequences_status` later — stops outbound mail rather than falling
 * through a list of exclusions.
 */
export function dueEnrollmentsSql(tenantId: string, limit = 100) {
  return sql`
    SELECT e.id, e.tenant_id, e.sequence_id, e.contact_id, e.current_step, e.next_step_at, e.status, e.metadata, s.metadata AS sequence_metadata
    FROM sequence_enrollments e
    JOIN sequences s
      ON s.id = e.sequence_id
     AND s.deleted_at IS NULL
     AND s.status = 'active'
    WHERE e.status = 'active'
      AND e.deleted_at IS NULL
      AND e.tenant_id = ${tenantId}::uuid
      AND e.next_step_at <= NOW()
    ORDER BY e.next_step_at ASC
    LIMIT ${limit}
    FOR UPDATE OF e SKIP LOCKED
  `;
}

/**
 * Batch contact fetch (#2392). `deleted_at IS NULL` keeps a tombstoned contact
 * out of the map, which surfaces downstream as `contact: null` — the email step
 * then cancels the enrollment instead of sending to a deleted person.
 */
export function contactLookupSql(tenantId: string, contactIds: readonly string[]) {
  return sql`
    SELECT id, email, phone, do_not_contact, unsubscribed, first_name, last_name FROM contacts
    WHERE tenant_id = ${tenantId}::uuid
      AND deleted_at IS NULL
      AND id IN (${sql.join(contactIds.map(id => sql`${id}::uuid`), sql`, `)})
  `;
}

/**
 * Step lookup (#2392): an inactive or tombstoned step must not execute. Shared
 * with the unit test so the predicate cannot drift away from the query.
 */
export function activeStepWhere(tenantId: string, sequenceIds: readonly string[]) {
  return and(
    eq(sequenceSteps.tenantId, tenantId),
    sql`${sequenceSteps.sequenceId} IN (${sql.join(sequenceIds.map(id => sql`${id}::uuid`), sql`, `)})`,
    eq(sequenceSteps.isActive, true),
    sql`${sequenceSteps.deletedAt} IS NULL`,
  );
}

/**
 * When an enrollment created right now is due to fire — the wait its own step 1
 * asks for (#2793).
 *
 * `sequence_enrollments.next_step_at` has no default and no trigger, and the
 * sweep requires `e.next_step_at <= NOW()`, where `NULL <= NOW()` is NULL. So a
 * row written without it is `active`, `currentStep: 1` and invisible to the cron
 * forever: no send, no error, no log line. Five of the six enrollment writers
 * did exactly that (`app/api/tenant/segments/[id]/enroll`, the contacts and
 * leads bulk routes, `sequences/[id]` and the automation engine); only
 * `contacts/[id]/enroll` set the column, and it did the arithmetic inline where
 * nobody could reuse it.
 *
 * One helper, called by every writer, so they cannot disagree about the starting
 * delay the way they disagree about it today. It mirrors `advanceOrCompleteStep`
 * exactly — the same `activeStepWhere`, the same `stepDelayMs`, and the step the
 * sweep will actually look up, which is number 1 because that is the
 * `currentStep` the writers put on the row.
 *
 * A sequence with no runnable step 1 comes back due now rather than NULL: the
 * sweep then completes the enrollment on the next tick, which is a short and
 * visible outcome instead of a permanent and silent one.
 */
export async function firstStepDueAt(
  reader: Pick<typeof db, 'select'>,
  tenantId: string,
  sequenceId: string,
): Promise<Date> {
  const [step] = await reader
    .select({
      delayDays: sequenceSteps.delayDays,
      delayHours: sequenceSteps.delayHours,
      delayMinutes: sequenceSteps.delayMinutes,
    })
    .from(sequenceSteps)
    .where(and(activeStepWhere(tenantId, [sequenceId]), eq(sequenceSteps.stepNumber, 1)))
    .limit(1);

  return new Date(Date.now() + stepDelayMs(step ?? {}));
}

/**
 * Row lock + re-check for the claim transaction (#2392). Must mirror
 * `dueEnrollmentsSql`: the gap between the sweep committing and this tx opening
 * is precisely when a delete/archive/un-enroll lands, and a re-check that only
 * tests `status = 'active'` will happily process a row whose sequence is gone.
 */
export function dueEnrollmentClaimSql(enrollmentId: string, tenantId: string) {
  return sql`
    SELECT e.id, e.status, e.current_step
    FROM sequence_enrollments e
    JOIN sequences s
      ON s.id = e.sequence_id
     AND s.deleted_at IS NULL
     AND s.status = 'active'
    WHERE e.id = ${enrollmentId}::uuid
      AND e.tenant_id = ${tenantId}::uuid
      AND e.status = 'active'
      AND e.deleted_at IS NULL
    FOR UPDATE OF e SKIP LOCKED
  `;
}

/**
 * Build the sequence email from step content. Pure CPU work (HMAC token +
 * sanitize) so it is safe to run inside the claim transaction — no SMTP or
 * other network I/O happens here (#2223).
 */
export function buildSequenceEmailPayload(
  enrollment: DueEnrollment,
  step: SequenceStepRow,
  variant?: { subject?: string; body?: string },
): PendingEmailSend {
  const APP_URL = process.env.NEXT_PUBLIC_APP_URL || '';
  // #1169: include the HMAC token so these links keep working now
  // that /api/unsubscribe requires and verifies it.
  const unsubToken = generateUnsubscribeToken(enrollment.contactId);
  const unsubLink = `${APP_URL}/api/unsubscribe?contact=${encodeURIComponent(enrollment.contactId)}&seq=${encodeURIComponent(enrollment.sequenceId)}&token=${unsubToken}`;
  const emailBody = sanitizeHTMLServer(interpolateContactFields(variant?.body ?? step.body ?? step.content ?? '', enrollment.contact));
  const html = `<div style="font-family:sans-serif;max-width:600px">${emailBody.replace(/\n/g,'<br>')}<br><br><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0"><p style="font-size:11px;color:#9ca3af">You received this email because you are enrolled in a follow-up sequence. <a href="${unsubLink}" style="color:#9ca3af">Unsubscribe</a></p></div>`;
  return {
    stepId: step.id,
    to: enrollment.contact?.email ?? '',
    subject: interpolateContactFields(variant?.subject ?? step.subject ?? 'Follow up', enrollment.contact),
    html,
    text: emailBody + `\n\nUnsubscribe: ${unsubLink}`,
    bodyText: emailBody,
    branchStep: readGotoStep(step.metadata) ?? undefined,
  };
}

/**
 * Replace the {{first_name}} / {{last_name}} / {{email}} placeholders the
 * sequence builder advertises. Unknown placeholders are left untouched so a
 * typo stays visible instead of silently rendering empty. The result is
 * sanitized by the caller, so contact-supplied text cannot inject HTML.
 */
export function interpolateContactFields(template: string, contact: DueEnrollment['contact']): string {
  if (!contact) return template;
  const values: Record<string, string> = {
    first_name: contact.firstName ?? '',
    last_name: contact.lastName ?? '',
    email: contact.email ?? '',
  };
  return template.replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (match, rawKey: string) => {
    const key = rawKey.toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key]! : match;
  });
}

/**
 * Advance the enrollment to the next step (or complete it) inside `tx`.
 * Shared by the synchronous step types and the post-send confirmation tx.
 */
export async function advanceOrCompleteStep(
  tx: DbTransaction,
  tenantId: string,
  enrollment: DueEnrollment,
  nextStepOverride?: number,
): Promise<void> {
  const nextStepNumber = nextStepOverride ?? enrollment.currentStep + 1;

  // #2771 — `SELECT public.calculate_sequence_step_date(now(), …, …)` could not ever have worked,
  // twice over. It binds three arguments to a function declared with two
  // (drizzle/migrations/0032_missing_db_functions.sql:32), and Postgres resolves by signature, so the
  // statement raises before its body runs — measured on a throwaway PG16 cluster with `0032:32-38`
  // applied: `function public.calculate_sequence_step_date(timestamp with time zone, uuid, integer)
  // does not exist`. And at its own arity the body is `RETURN NOW() + interval '1 day'` (`0032:37`):
  // it ignores both parameters and can never return NULL, while the branch below keys on exactly that
  // absence to decide a sequence has run out of steps. So the schedule was a flat day, whatever the
  // step's own `delay_days` / `delay_hours` / `delay_minutes` (drizzle/schema/marketing.ts:41-43) say —
  // and `app/api/tenant/sequences/route.ts:107-109` writes the caller's `delay_minutes` into the
  // hours/minutes pair and leaves `delay_days` at 0.
  //
  // The row this function needs is the same row the cron already looks up to decide what to do at all:
  // `app/api/cron/process-sequences/route.ts:141` resolves the current step from a map built with
  // `activeStepWhere`, and treats "not in the map" as completion (`route.ts:143-153`). Reading the next
  // step here with that same predicate makes the absence meaningful instead of a `NULL` no function can
  // produce — and it subsumes the second lookup this function used to do for the log row's `step_id`.
  const nextStep = await tx.query.sequenceSteps.findFirst({
    columns: { id: true, delayDays: true, delayHours: true, delayMinutes: true },
    where: and(
      activeStepWhere(tenantId, [enrollment.sequenceId]),
      eq(sequenceSteps.stepNumber, nextStepNumber)
    )
  });

  if (!nextStep) {
    // No more active steps, mark as completed
    await tx.update(sequenceEnrollments)
      .set({
        status: 'completed',
        completedAt: new Date(),
        updatedAt: new Date()
      })
      .where(and(eq(sequenceEnrollments.id, enrollment.id), eq(sequenceEnrollments.tenantId, tenantId)));
    return;
  }

  const nextStepAt = new Date(Date.now() + stepDelayMs(nextStep));

  await tx.update(sequenceEnrollments)
    .set({
      currentStep: nextStepNumber,
      nextStepAt,
      updatedAt: new Date()
    })
    .where(and(eq(sequenceEnrollments.id, enrollment.id), eq(sequenceEnrollments.tenantId, tenantId)));

  await tx.insert(sequenceStepLogs).values({
    enrollmentId: enrollment.id,
    stepId: nextStep.id,
    tenantId: enrollment.tenantId,
    status: 'pending',
    scheduledAt: nextStepAt,
  });
}

/**
 * The status `finalizeStepLog` writes for a step the cron has just finished
 * handling. `sent` only for a step that actually did something deliverable
 * (#2795): `skipped` covers the types that wait or that the contact cannot
 * receive, and `failed` the ones that errored or have no handler at all.
 */
export type StepLogOutcome = 'sent' | 'skipped' | 'failed';

/**
 * Mark the step log with the outcome the caller stated and advance (or
 * reschedule) the enrollment, all inside `tx`. Returns true when the enrollment
 * was advanced.
 */
export async function finalizeStepLog(
  tx: DbTransaction,
  tenantId: string,
  enrollment: DueEnrollment,
  step: SequenceStepRow,
  outcome: StepLogOutcome,
  errorMessage: string | null,
  branchStep?: number,
): Promise<boolean> {
  await tx.update(sequenceStepLogs)
    .set({
      status: outcome,
      executedAt: new Date(),
      errorMessage: errorMessage,
      updatedAt: new Date()
    })
    .where(and(
      eq(sequenceStepLogs.enrollmentId, enrollment.id),
      eq(sequenceStepLogs.stepId, step.id),
      eq(sequenceStepLogs.status, 'pending'),
      eq(sequenceStepLogs.tenantId, tenantId)
    ));

  if (outcome === 'failed') {
    // Stop the enrollment instead of pushing nextStepAt forward forever. The
    // old "retry in 1h" left the log 'failed', and the next sweep saw an
    // existing non-pending log and returned noop: the contact silently stopped
    // receiving the rest of the sequence with no terminal state to notice.
    // Email-provider rejections are retried separately (they revert the claim
    // to pending); this branch is for steps the cron could not run at all.
    await tx.update(sequenceEnrollments)
      .set({ status: 'error', nextStepAt: null, updatedAt: new Date() })
      .where(and(eq(sequenceEnrollments.id, enrollment.id), eq(sequenceEnrollments.tenantId, tenantId)));
    return false;
  }

  await advanceOrCompleteStep(tx, tenantId, enrollment, branchStep);
  return true;
}

/**
 * Cancel an email enrollment whose contact no longer resolves (#2392) and
 * cancel the step log that was waiting on it, so the run reports a terminal
 * state instead of an executed step.
 */
export async function cancelEnrollmentForMissingContact(
  tx: DbTransaction,
  tenantId: string,
  enrollment: DueEnrollment,
  step: SequenceStepRow,
): Promise<void> {
  await tx.update(sequenceEnrollments)
    .set({ status: 'cancelled', completedAt: new Date(), updatedAt: new Date() })
    .where(and(
      eq(sequenceEnrollments.id, enrollment.id),
      eq(sequenceEnrollments.tenantId, tenantId),
      eq(sequenceEnrollments.status, 'active'),
    ));

  await tx.update(sequenceStepLogs)
    .set({
      status: 'cancelled',
      executedAt: new Date(),
      errorMessage: 'Contact row is gone (deleted or tombstoned) — enrollment cancelled',
      updatedAt: new Date(),
    })
    .where(and(
      eq(sequenceStepLogs.enrollmentId, enrollment.id),
      eq(sequenceStepLogs.stepId, step.id),
      eq(sequenceStepLogs.status, 'pending'),
      eq(sequenceStepLogs.tenantId, tenantId),
    ));
}
