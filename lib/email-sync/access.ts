/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Who may read synced mail and who may replace the mailbox (finder4 #5).
 *
 * The mailbox is one `integrations` row per tenant and provider type, and the
 * sync stores every listed message, linked to a contact or not. Before this,
 * any `contacts.view` member could read all of it and any `contacts.email`
 * member could swap or disconnect the mailbox.
 *
 * - The member who connected the mailbox (`config.connectedBy`) and workspace
 *   admins see every thread of it.
 * - Every other member sees a thread only when it is linked to a contact they
 *   may view, by the same rule as the contacts routes: `contacts.view_all`, or
 *   assigned/created by them, or a record grant. Unlinked threads are hidden.
 * - Only the owner or an admin may replace or disconnect an active mailbox.
 *
 * Rows connected before this fix carry no `connectedBy`. Their `user_id` is
 * not trusted as the owner, because a reconnect by another member used to
 * overwrite the tokens without changing it. For those rows only admins count
 * as the owner.
 */
import { or, sql, type SQL } from 'drizzle-orm';
import type { AuthContext } from '@/lib/auth/middleware';
import { contacts, emailThreads, integrations } from '@/drizzle/schema';
import { ownerScope } from '@/lib/api/owner-scope';
import { getRecordGrantCondition } from '@/lib/rbac/record-scope';
import { isWorkspaceAdmin } from './mailbox-owner';

export { MAILBOX_OWNED_BY_OTHER, canManageMailbox, isWorkspaceAdmin, mailboxOwnerId } from './mailbox-owner';

/**
 * Extra WHERE term for `email_threads` reads: `undefined` for admins (whole
 * inbox), otherwise "my mailbox, or linked to a contact I may view".
 */
export async function inboxThreadScope(ctx: AuthContext): Promise<SQL | undefined> {
  if (isWorkspaceAdmin(ctx)) return undefined;

  // Deliberately ignores is_active/deleted_at: a retired mailbox's threads
  // stay with the member who connected it.
  const ownMailbox = sql`EXISTS (
    SELECT 1 FROM ${integrations}
    WHERE ${integrations.id} = ${emailThreads.mailboxId}
      AND ${integrations.tenantId} = ${ctx.tenantId}
      AND ${integrations.config}->>'connectedBy' = ${ctx.userId}
  )`;

  const owner = ownerScope(ctx, 'contacts.view_all', contacts);
  let contactRule: SQL = sql`TRUE`;
  if (owner) {
    const grant = await getRecordGrantCondition(ctx, 'contacts', contacts.id);
    contactRule = grant ? or(owner, grant)! : owner;
  }
  const visibleContact = sql`(${emailThreads.contactId} IS NOT NULL AND EXISTS (
    SELECT 1 FROM ${contacts}
    WHERE ${contacts.id} = ${emailThreads.contactId}
      AND ${contacts.tenantId} = ${ctx.tenantId}
      AND ${contacts.deletedAt} IS NULL
      AND ${contactRule}
  ))`;

  return or(ownMailbox, visibleContact)!;
}
