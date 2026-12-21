/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Carry a lead's history onto the contact it becomes (#4623).
 *
 * `convertLeadCore` merges the lead's notes into the contact, but the history
 * stayed behind: `lead_activities` rows only point at the lead, and unified
 * `activities` rows that already carried both columns kept `contact_id` null.
 * The converted contact's timeline therefore started empty even though the
 * relationship had months of history.
 *
 * Runs inside the conversion transaction, so a failed move rolls the whole
 * conversion back with it. Nothing is deleted: the lead keeps its own history
 * for the lead page, and the contact gets linked copies marked with
 * `migrated_from_lead_activity_id` so they are identifiable.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { activities, leadActivities, tasks } from '@/drizzle/schema';
import type { db as dbType } from '@/drizzle/db';

export interface MoveLeadHistoryResult {
  /** Lead-activity rows copied onto the contact timeline. */
  copied: number;
}

export async function moveLeadHistoryToContact(
  tx: typeof dbType,
  params: { tenantId: string; leadId: string; contactId: string; actorId: string }
): Promise<MoveLeadHistoryResult> {
  const { tenantId, leadId, contactId, actorId } = params;

  // 1. Unified activities already have both columns: fill the contact link so
  //    the contact's system-events timeline shows what happened on the lead.
  await tx.update(activities)
    .set({ contactId })
    .where(and(
      eq(activities.tenantId, tenantId),
      eq(activities.leadId, leadId),
      isNull(activities.contactId)
    ));

  // 2. Tasks attach to either record; keep the lead link but make the task
  //    reachable from the customer too.
  await tx.update(tasks)
    .set({ contactId })
    .where(and(
      eq(tasks.tenantId, tenantId),
      eq(tasks.leadId, leadId),
      isNull(tasks.contactId)
    ));

  // 3. `lead_activities` has no contact column, so its rows are copied into
  //    `activities` (which does) instead of being re-pointed or deleted.
  const history = await tx.select({
    id: leadActivities.id,
    activityType: leadActivities.activityType,
    description: leadActivities.description,
    subject: leadActivities.subject,
    body: leadActivities.body,
    activityData: leadActivities.activityData,
    performedBy: leadActivities.performedBy,
    performedAt: leadActivities.performedAt,
  }).from(leadActivities).where(and(
    eq(leadActivities.tenantId, tenantId),
    eq(leadActivities.leadId, leadId),
    isNull(leadActivities.deletedAt)
  ));

  if (history.length > 0) {
    await tx.insert(activities).values(history.map((row) => ({
      tenantId,
      userId: row.performedBy ?? actorId,
      contactId,
      leadId,
      entityType: 'lead',
      entityId: leadId,
      eventType: row.activityType,
      action: 'lead_history',
      description: row.description ?? row.subject ?? null,
      metadata: {
        ...((row.activityData as Record<string, unknown> | null) ?? {}),
        migrated_from_lead_activity_id: row.id,
        ...(row.body ? { body: row.body } : {}),
      },
      ...(row.performedAt ? { createdAt: row.performedAt } : {}),
    })));
  }

  // 4. One conversion entry on the contact timeline, so the merge point is
  //    visible where the customer is read from now on.
  await tx.insert(activities).values({
    tenantId,
    userId: actorId,
    contactId,
    leadId,
    entityType: 'lead',
    entityId: leadId,
    eventType: 'converted',
    action: 'convert',
    description: 'Lead converted to contact',
  });

  return { copied: history.length };
}
