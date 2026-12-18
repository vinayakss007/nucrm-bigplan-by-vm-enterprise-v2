/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 follow-up — the one lead-score write.
 *
 * Both the direct AI path (`computeLeadScore` in lib/ai/lead-scoring.ts, policy
 * `change`) and the approved-proposal path (lib/ai/action-executors.ts) call
 * this, so approving an AI proposal executes exactly the code the direct path
 * runs.
 *
 * Tenant-scoped on both statements and compare-and-swap when a base version is
 * supplied: an approval staged against a record someone has since edited must
 * report `stale`, never overwrite the newer value.
 */
import { db } from '@/drizzle/db';
import { leads } from '@/drizzle/schema/crm';
import { and, eq, isNull, sql } from 'drizzle-orm';

export interface LeadScoreWrite {
  tenantId: string;
  leadId: string;
  score: number;
  /** Stored under `metadata.ai_scoring`, the shape the lead-scoring page reads. */
  aiAnalysis?: unknown;
  /** The record version the proposal was made against (ISO string or Date). */
  baseUpdatedAt?: string | Date | null;
}

export interface LeadScoreWriteResult {
  applied: boolean;
  reason?: 'lead_not_found' | 'stale';
}

export async function writeLeadScore(input: LeadScoreWrite): Promise<LeadScoreWriteResult> {
  const { tenantId, leadId, score, aiAnalysis } = input;
  const baseMs = input.baseUpdatedAt ? new Date(input.baseUpdatedAt).getTime() : null;
  const now = new Date();

  return db.transaction(async (tx) => {
    // Row lock serialises concurrent scoring of the same lead; the tenant
    // clause keeps a forged id from reaching another tenant's row.
    const [lead] = await tx
      .select({ id: leads.id, updatedAt: leads.updatedAt })
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.tenantId, tenantId), isNull(leads.deletedAt)))
      .for('update')
      .limit(1);
    if (!lead) return { applied: false, reason: 'lead_not_found' };

    if (baseMs !== null && lead.updatedAt && lead.updatedAt.getTime() !== baseMs) {
      return { applied: false, reason: 'stale' };
    }

    await tx
      .update(leads)
      .set({
        score,
        updatedAt: now,
        metadata: sql`jsonb_set(COALESCE(${leads.metadata}, '{}'::jsonb), '{ai_scoring}', ${JSON.stringify(aiAnalysis ?? null)}::jsonb)`,
      })
      .where(and(eq(leads.id, leadId), eq(leads.tenantId, tenantId)));

    return { applied: true };
  });
}
