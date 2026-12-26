/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Channel-agnostic claim/confirm helpers for the process-sequences cron (#4759).
 *
 * Before this, the claim → send → confirm flow was inlined for email only, so a
 * WhatsApp step had no handler and was recorded as failed. The flow is the same
 * for any network channel: claim the step log inside the transaction, send
 * AFTER it commits, then confirm or revert in a second short transaction.
 * Keeping it here (instead of a second copy in the route) is what lets the
 * route stay under its 500-line ratchet.
 */
import { eq, and } from 'drizzle-orm';
import { sequenceEnrollments, sequenceStepLogs } from '@/drizzle/schema';
import { logError } from '@/lib/errors-server';
import {
  advanceOrCompleteStep,
  type DbTransaction,
  type DueEnrollment,
  type SequenceStepRow,
} from './sequence-steps';
import { readGotoStep } from './sequence-branch';

export type StepClaim =
  /** The log moved pending → sending; the caller may dispatch. */
  | { kind: 'claimed' }
  /** A previous run died after claiming; finalized as sent and advanced. */
  | { kind: 'recovered' }
  /** Already sent/failed/skipped/cancelled — nothing to do. */
  | { kind: 'noop' };

/**
 * Claim a step log for sending, recovering a stale `sending` row on the way.
 *
 * At-most-once: a row left `sending` by a crashed run is finalized as sent and
 * never resent (a duplicate message is worse than a missed one) — the same
 * contract the email path documented in #2223.
 */
export async function claimStepLog(
  tx: DbTransaction,
  tenantId: string,
  enrollment: DueEnrollment,
  step: SequenceStepRow,
): Promise<StepClaim> {
  const claimed = await tx.update(sequenceStepLogs)
    .set({ status: 'sending', updatedAt: new Date() })
    .where(and(
      eq(sequenceStepLogs.enrollmentId, enrollment.id),
      eq(sequenceStepLogs.stepId, step.id),
      eq(sequenceStepLogs.status, 'pending'),
      eq(sequenceStepLogs.tenantId, tenantId),
    ))
    .returning({ id: sequenceStepLogs.id });

  if (claimed.length > 0) return { kind: 'claimed' };

  const existingLogs = await tx.query.sequenceStepLogs.findMany({
    columns: { id: true, status: true },
    where: and(
      eq(sequenceStepLogs.enrollmentId, enrollment.id),
      eq(sequenceStepLogs.stepId, step.id),
      eq(sequenceStepLogs.tenantId, tenantId),
    ),
    limit: 1,
  });
  const existing = existingLogs[0];

  if (existing?.status === 'sending') {
    void logError({
      error: new Error('Recovering stale "sending" step log; message NOT resent'),
      context: 'cron/process-sequences recovery',
      metadata: { enrollmentId: enrollment.id, stepId: step.id },
    });
    await tx.update(sequenceStepLogs)
      .set({ status: 'sent', executedAt: new Date(), updatedAt: new Date() })
      .where(and(
        eq(sequenceStepLogs.enrollmentId, enrollment.id),
        eq(sequenceStepLogs.stepId, step.id),
        eq(sequenceStepLogs.status, 'sending'),
        eq(sequenceStepLogs.tenantId, tenantId),
      ));
    await advanceOrCompleteStep(tx, tenantId, enrollment);
    return { kind: 'recovered' };
  }

  if (!existing) {
    // Legacy enrollment with no log row: insert the claim so future runs are
    // guarded too, then send after commit.
    await tx.insert(sequenceStepLogs).values({
      enrollmentId: enrollment.id,
      stepId: step.id,
      tenantId: enrollment.tenantId,
      status: 'sending',
      // Raw-SQL enrollment rows can surface next_step_at as a string; Drizzle's
      // timestamp mapper calls value.toISOString() and throws otherwise
      // (observed as "a.toISOString is not a function" in the cron error log).
      scheduledAt: enrollment.nextStepAt instanceof Date ? enrollment.nextStepAt : new Date(enrollment.nextStepAt),
    });
    return { kind: 'claimed' };
  }

  return { kind: 'noop' };
}

/**
 * Confirm a dispatched send: mark the log sent and advance, or revert the claim
 * to pending and retry in an hour. Runs in its own short transaction (#2223).
 */
export async function confirmStepSend(
  tx: DbTransaction,
  tenantId: string,
  enrollment: DueEnrollment,
  stepId: string,
  success: boolean,
  errorMessage: string | null,
  branchStep?: number,
): Promise<void> {
  if (!success) {
    await tx.update(sequenceStepLogs)
      .set({ status: 'pending', executedAt: null, errorMessage, updatedAt: new Date() })
      .where(and(
        eq(sequenceStepLogs.enrollmentId, enrollment.id),
        eq(sequenceStepLogs.stepId, stepId),
        eq(sequenceStepLogs.status, 'sending'),
        eq(sequenceStepLogs.tenantId, tenantId),
      ));
    await tx.update(sequenceEnrollments)
      .set({ nextStepAt: new Date(Date.now() + 3600000), updatedAt: new Date() })
      .where(and(eq(sequenceEnrollments.id, enrollment.id), eq(sequenceEnrollments.tenantId, tenantId)));
    return;
  }

  await tx.update(sequenceStepLogs)
    .set({ status: 'sent', executedAt: new Date(), errorMessage: null, updatedAt: new Date() })
    .where(and(
      eq(sequenceStepLogs.enrollmentId, enrollment.id),
      eq(sequenceStepLogs.stepId, stepId),
      eq(sequenceStepLogs.status, 'sending'),
      eq(sequenceStepLogs.tenantId, tenantId),
    ));

  await advanceOrCompleteStep(tx, tenantId, enrollment, branchStep);
}

/** The WhatsApp message a claim returns to the send phase. */
export function buildSequenceWhatsAppPayload(
  enrollment: DueEnrollment,
  step: SequenceStepRow,
  variant?: { body?: string },
): { stepId: string; to: string; bodyText: string; branchStep?: number } {
  return {
    stepId: step.id,
    to: enrollment.contact?.phone ?? '',
    bodyText: variant?.body ?? step.body ?? step.content ?? '',
    branchStep: readGotoStep(step.metadata) ?? undefined,
  };
}
