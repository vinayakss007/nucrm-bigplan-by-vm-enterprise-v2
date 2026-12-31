/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Convert a lead at most once (finder3 #11).
 *
 * `convertLeadCore` reads the lead and checks "already converted" before its
 * transaction. Two conversions of the same lead (a double-click, a client retry,
 * a single convert racing a bulk convert) both passed that check; the tenant row
 * lock only queued them, and the second still inserted a deal (and, for a legacy
 * lead without `contact_id`, a contact).
 *
 * `claimLeadForConversion` is the transaction's first statement: it locks the
 * lead row FOR UPDATE and re-checks it. A concurrent conversion waits on that
 * lock, then reads the committed `converted` state and stops. Lock order is lead
 * then tenant row, the same in every conversion, so two conversions cannot
 * deadlock on each other.
 */
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { deals, leads } from '@/drizzle/schema';
import type { db as dbType } from '@/drizzle/db';

export type LeadClaim =
  | { state: 'claimed'; contactId: string | null }
  | { state: 'not_found' }
  | { state: 'already_converted'; contactId: string; dealId: string | null };

/** The deal a previous conversion of this lead created, if any. */
export async function findConversionDeal(
  tx: typeof dbType,
  tenantId: string,
  leadId: string,
): Promise<string | null> {
  const [row] = await tx.select({ id: deals.id })
    .from(deals)
    .where(and(
      eq(deals.tenantId, tenantId),
      sql`${deals.metadata}->>'source_lead_id' = ${leadId}`,
      isNull(deals.deletedAt),
    ))
    .orderBy(asc(deals.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Lock the lead row for the rest of the transaction and decide whether this
 * conversion may proceed. Uses the same "converted" rule as the pre-check in
 * `convertLeadCore` (status `converted` with a contact recorded).
 */
export async function claimLeadForConversion(
  tx: typeof dbType,
  params: { tenantId: string; leadId: string; leadScope?: SQL },
): Promise<LeadClaim> {
  const { tenantId, leadId, leadScope } = params;
  const [row] = await tx.select({
    leadStatus: leads.leadStatus,
    contactId: leads.contactId,
    convertedContactId: leads.convertedContactId,
  })
    .from(leads)
    .where(and(eq(leads.id, leadId), eq(leads.tenantId, tenantId), isNull(leads.deletedAt), leadScope))
    .limit(1)
    .for('update');

  if (!row) return { state: 'not_found' };
  if (row.leadStatus === 'converted' && row.convertedContactId) {
    return {
      state: 'already_converted',
      contactId: row.convertedContactId,
      dealId: await findConversionDeal(tx, tenantId, leadId),
    };
  }
  return { state: 'claimed', contactId: row.contactId ?? null };
}

/** The `convertLeadCore` result for a claim that did not go through. */
export function claimRefusal(claim: Exclude<LeadClaim, { state: 'claimed' }>):
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'already_converted'; contactId: string; dealId: string | null } {
  if (claim.state === 'not_found') return { ok: false, reason: 'not_found' };
  return { ok: false, reason: 'already_converted', contactId: claim.contactId, dealId: claim.dealId };
}
