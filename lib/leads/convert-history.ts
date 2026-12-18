/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Carry a lead's history onto the contact it converts into (#4623).
 *
 * `lead_activities.lead_id` is NOT NULL and FK-bound to `leads`, so the rows
 * cannot be re-pointed at a contact. The contact timeline is the unified
 * `activities` table (which has both `lead_id` and `contact_id`), so conversion
 * mirrors each lead activity there in the same transaction. A marker row
 * (`event_type = 'lead_history'`) makes the copy idempotent: a retried or
 * duplicated conversion call copies nothing twice.
 */
import { and, eq } from 'drizzle-orm';
import { activities, leadActivities } from '@/drizzle/schema';
import type { RlsTransaction } from '@/lib/db/rls';

export const LEAD_HISTORY_EVENT = 'lead_history';

export interface CopyLeadHistoryParams {
  tenantId: string;
  leadId: string;
  contactId: string;
  actorId: string;
}

/**
 * @returns how many activity rows were copied (0 when already done).
 */
export async function copyLeadHistoryToContact(
  tx: Pick<RlsTransaction, 'query' | 'insert'>,
  params: CopyLeadHistoryParams
): Promise<number> {
  const { tenantId, leadId, contactId, actorId } = params;

  const marker = await tx.query.activities.findFirst({
    where: and(
      eq(activities.tenantId, tenantId),
      eq(activities.leadId, leadId),
      eq(activities.contactId, contactId),
      eq(activities.eventType, LEAD_HISTORY_EVENT)
    ),
    columns: { id: true },
  });
  if (marker) return 0;

  const history = await tx.query.leadActivities.findMany({
    where: and(eq(leadActivities.tenantId, tenantId), eq(leadActivities.leadId, leadId)),
    columns: {
      id: true,
      activityType: true,
      description: true,
      subject: true,
      body: true,
      activityData: true,
      performedBy: true,
      performedAt: true,
      createdAt: true,
    },
  });
  if (history.length === 0) return 0;

  await tx.insert(activities).values(
    history.map((entry) => ({
      tenantId,
      userId: entry.performedBy ?? actorId,
      leadId,
      contactId,
      entityType: 'lead',
      entityId: leadId,
      eventType: LEAD_HISTORY_EVENT,
      action: entry.activityType,
      description: entry.description ?? entry.subject ?? entry.body ?? `Lead activity: ${entry.activityType}`,
      metadata: {
        source: 'lead_conversion',
        lead_activity_id: entry.id,
        activity_type: entry.activityType,
        activity_data: entry.activityData ?? null,
      },
      // Keep the timeline chronological rather than stamping every copied row
      // with the conversion time.
      createdAt: entry.performedAt ?? entry.createdAt ?? undefined,
    }))
  );

  return history.length;
}
