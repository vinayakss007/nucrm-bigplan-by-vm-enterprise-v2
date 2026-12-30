/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import {
  aiEmailDrafts, bookings, callLogs, callNotes, callRecordings, churnPredictions, contactEmails,
  contactLifecycleHistory, contracts, conversationMetrics, csatSurveys, documents, emailClicks,
  emailDrafts, emailLog, emailOpens, emailThreads, emailTracking, fileAttachments, formSubmissions,
  invoices, leadAssignments, leadWarmingMessages, leadWarmingReplies, leadWarmingSchedule, meetings,
  notes, activities, orders, quotes, serviceSubscriptions, services, smsMessages, supportTickets,
  ticketReplies, visitors, voiceCalls, whatsappConversations, workflowExecutions,
} from '@/drizzle/schema';
import type { DbTransaction } from '@/lib/db/soft-delete';

/**
 * #finder2-2 — contact merge re-points every reference to the duplicate.
 *
 * The merge route used to move only deals, activities, tasks, leads,
 * follow-ups, record links, scores and tags. Every other table with a
 * `contact_id` (invoices, quotes, tickets, contracts, emails, WhatsApp, …) kept
 * pointing at the trashed duplicate: the kept contact did not show them, and
 * `purge_trash()` later set them to NULL (`ON DELETE SET NULL`) or deleted them
 * (`whatsapp_conversations` and its messages are `ON DELETE CASCADE`).
 *
 * The route still moves the tables it always moved, by name. This module moves
 * the rest. `tests/unit/contact-merge-relinks-all-audit.test.ts` walks every
 * table in drizzle/schema and fails when a foreign key to `contacts.id` is in
 * neither list nor in `CONTACT_FK_NOT_RELINKED`.
 */

interface Relink {
  table: PgTable;
  column: PgColumn;
  /** The drizzle property name of `column`, for `.set()`. */
  key: string;
  tenant: PgColumn;
}

const fk = <T extends PgTable & { tenantId: PgColumn }>(table: T, key: keyof T & string): Relink => ({
  table,
  column: table[key] as unknown as PgColumn,
  key,
  tenant: table.tenantId,
});

/** Plain foreign keys to contacts.id: no uniqueness involving the column. */
export const CONTACT_FK_RELINKS: readonly Relink[] = [
  fk(invoices, 'contactId'),
  fk(quotes, 'contactId'),
  fk(orders, 'contactId'),
  fk(contracts, 'contactId'),
  fk(services, 'contactId'),
  fk(serviceSubscriptions, 'contactId'),
  fk(supportTickets, 'contactId'),
  fk(ticketReplies, 'contactId'),
  fk(csatSurveys, 'contactId'),
  fk(meetings, 'contactId'),
  fk(bookings, 'contactId'),
  fk(emailThreads, 'contactId'),
  fk(emailLog, 'contactId'),
  fk(emailTracking, 'contactId'),
  fk(emailOpens, 'contactId'),
  fk(emailClicks, 'contactId'),
  fk(emailDrafts, 'contactId'),
  fk(aiEmailDrafts, 'contactId'),
  fk(callLogs, 'contactId'),
  fk(callNotes, 'contactId'),
  fk(callRecordings, 'contactId'),
  fk(voiceCalls, 'contactId'),
  fk(smsMessages, 'contactId'),
  // whatsapp_messages hang off the conversation, so they follow it.
  fk(whatsappConversations, 'contactId'),
  fk(conversationMetrics, 'contactId'),
  fk(formSubmissions, 'contactId'),
  fk(leadAssignments, 'contactId'),
  fk(contactLifecycleHistory, 'contactId'),
  fk(churnPredictions, 'contactId'),
  fk(workflowExecutions, 'contactId'),
  fk(leadWarmingMessages, 'contactId'),
  fk(leadWarmingReplies, 'contactId'),
  fk(visitors, 'identifiedContactId'),
];

/**
 * Foreign keys whose column is part of a partial unique index on live rows.
 * A duplicate row whose key already exists live on the kept contact is the
 * same fact twice: it is tombstoned instead of moved, so the move cannot hit
 * the index. Everything else moves.
 */
export const CONTACT_FK_RELINKS_UNIQUE: readonly (Relink & { also: PgColumn; deletedAt: PgColumn })[] = [
  { ...fk(contactEmails, 'contactId'), also: contactEmails.email, deletedAt: contactEmails.deletedAt },
  { ...fk(leadWarmingSchedule, 'contactId'), also: leadWarmingSchedule.campaignId, deletedAt: leadWarmingSchedule.deletedAt },
];

/** Polymorphic `(entity_type, entity_id)` references with type 'contact'. */
export const CONTACT_ENTITY_RELINKS: readonly (Relink & { entityType: PgColumn })[] = [
  { ...fk(notes, 'entityId'), entityType: notes.entityType },
  { ...fk(documents, 'entityId'), entityType: documents.entityType },
  { ...fk(fileAttachments, 'entityId'), entityType: fileAttachments.entityType },
  { ...fk(activities, 'entityId'), entityType: activities.entityType },
];

/**
 * Foreign keys to contacts.id this module deliberately leaves alone, with the
 * reason. The route moves the first group itself.
 */
export const CONTACT_FK_NOT_RELINKED: Readonly<Record<string, string>> = {
  'deals.contact_id': 'moved by the route',
  'activities.contact_id': 'moved by the route',
  'tasks.contact_id': 'moved by the route',
  'leads.contact_id': 'moved by the route',
  'leads.converted_contact_id': 'moved by the route',
  'follow_ups.contact_id': 'moved by the route',
  'contact_scores.contact_id': 'moved by the route (unique per contact)',
  'contact_tags.contact_id': 'merged by the route (composite primary key, no tenant column)',
  'contact_merge_history.primary_contact_id': 'the merge record itself names both contacts',
  'contact_merge_history.merged_contact_id': 'the merge record itself names both contacts',
  'sequence_enrollments.contact_id':
    'cancelled, not moved (#2392): a moved enrollment would block or re-send the primary\'s drips',
};

/** Re-point every reference in the lists above from `duplicateId` to `primaryId`. */
export async function relinkContactReferences(
  tx: DbTransaction,
  tenantId: string,
  duplicateId: string,
  primaryId: string,
): Promise<void> {
  const move = (r: Relink, ...extra: (SQL | undefined)[]) =>
    tx.update(r.table)
      .set({ [r.key]: primaryId } as never)
      .where(and(eq(r.column, duplicateId), eq(r.tenant, tenantId), ...extra));

  for (const r of CONTACT_FK_RELINKS) await move(r);

  for (const r of CONTACT_FK_RELINKS_UNIQUE) {
    // Same key already live on the primary: the duplicate's row is redundant.
    const clash = sql`EXISTS (SELECT 1 FROM ${r.table} AS keep WHERE keep.${sql.identifier(r.column.name)} = ${primaryId}
      AND keep.${sql.identifier(r.also.name)} = ${r.also} AND keep.${sql.identifier(r.deletedAt.name)} IS NULL)`;
    await tx.update(r.table)
      .set({ deletedAt: new Date() } as never)
      .where(and(eq(r.column, duplicateId), eq(r.tenant, tenantId), isNull(r.deletedAt), clash));
    await move(r);
  }

  for (const r of CONTACT_ENTITY_RELINKS) await move(r, eq(r.entityType, 'contact'));
}
