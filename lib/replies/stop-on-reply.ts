/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * What happens to a drip when the client answers.
 *
 * `sequence_enrollments` has no reply-stop of its own: a contact who replies
 * from WhatsApp (the one inbound channel that is stored against the contact)
 * kept receiving the remaining automated steps. Pausing instead of cancelling
 * keeps the choice with the team: `paused` rows are excluded by the due
 * sweep's `status = 'active'` filter, pending step logs stay pending, and a
 * human can resume or un-enroll deliberately.
 */
import { and, eq } from 'drizzle-orm';
import { sequenceEnrollments } from '@/drizzle/schema';
import type { RlsTransaction } from '@/lib/db/rls';

/**
 * Pause every active sequence enrollment for one contact.
 * Must run inside the caller's tenant transaction (RLS context set).
 * Returns how many enrollments were paused.
 */
export async function pauseSequencesForReply(
  tx: RlsTransaction,
  tenantId: string,
  contactId: string,
): Promise<number> {
  const paused = await tx
    .update(sequenceEnrollments)
    .set({ status: 'paused', updatedAt: new Date() })
    .where(and(
      eq(sequenceEnrollments.tenantId, tenantId),
      eq(sequenceEnrollments.contactId, contactId),
      eq(sequenceEnrollments.status, 'active'),
    ))
    .returning({ id: sequenceEnrollments.id });

  return paused.length;
}
