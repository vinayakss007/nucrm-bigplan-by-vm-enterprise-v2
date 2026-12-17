/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — the one contact-score write.
 *
 * Both the direct AI path (`scoreLead` in lib/ai/scoring.ts, policy `change`)
 * and the approved-proposal path (lib/ai/action-executors.ts) call this, so
 * approving an AI proposal executes exactly the code the manual action runs.
 *
 * Tenant-scoped on both statements and compare-and-swap when a base version is
 * supplied: an approval staged against a record someone has since edited must
 * report `stale`, never overwrite the newer value.
 */
import { db } from '@/drizzle/db';
import { contacts, contactScores } from '@/drizzle/schema/crm';
import { and, eq, isNull } from 'drizzle-orm';

export interface ContactScoreWrite {
  tenantId: string;
  contactId: string;
  score: number;
  factors: unknown;
  /** The record version the proposal was made against (ISO string or Date). */
  baseUpdatedAt?: string | Date | null;
}

export interface ContactScoreWriteResult {
  applied: boolean;
  reason?: 'contact_not_found' | 'stale';
}

export async function writeContactScore(input: ContactScoreWrite): Promise<ContactScoreWriteResult> {
  const { tenantId, contactId, score, factors } = input;
  const baseMs = input.baseUpdatedAt ? new Date(input.baseUpdatedAt).getTime() : null;
  const now = new Date();

  return db.transaction(async (tx) => {
    // Row lock serialises concurrent scoring of the same contact; the tenant
    // clause keeps a forged id from reaching another tenant's row.
    const [contact] = await tx
      .select({ id: contacts.id, updatedAt: contacts.updatedAt })
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId), isNull(contacts.deletedAt)))
      .for('update')
      .limit(1);
    if (!contact) return { applied: false, reason: 'contact_not_found' };

    if (baseMs !== null && contact.updatedAt && contact.updatedAt.getTime() !== baseMs) {
      return { applied: false, reason: 'stale' };
    }

    await tx
      .insert(contactScores)
      .values({
        tenantId,
        contactId,
        overallScore: score,
        scoreFactors: factors,
        lastCalculatedAt: now,
      })
      .onConflictDoUpdate({
        target: [contactScores.contactId],
        set: {
          overallScore: score,
          scoreFactors: factors,
          lastCalculatedAt: now,
          updatedAt: now,
        },
      });

    await tx
      .update(contacts)
      .set({ score, updatedAt: now })
      .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));

    return { applied: true };
  });
}
