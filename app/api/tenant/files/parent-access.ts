/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { DbClient } from '@/drizzle/db';
import { companies, contacts, deals, leads, notes, tasks } from '@/drizzle/schema';
import { can, type AuthContext } from '@/lib/auth/middleware';
import { hasRecordGrant } from '@/lib/rbac/record-scope';

/**
 * Who may see a file attachment (finder2 #10).
 *
 * `GET /api/tenant/files` signed a download URL, or listed a record's files,
 * after `requireAuth` only. An attachment is now visible exactly when its
 * parent record is, by the rule the parent's own detail route applies
 * (contacts/[id], deals/[id], companies/[id], tasks/[id]): the entity's `view`
 * permission, then `view_all`, or owning the row (assigned_to / created_by), or
 * an explicit record grant. A file on a note follows the note's parent.
 * The route checks `documents.view` before this.
 */
interface Parent {
  table: PgTable;
  id: PgColumn;
  tenantId: PgColumn;
  deletedAt: PgColumn;
  assignedTo: PgColumn;
  createdBy: PgColumn;
  /** Record-grant entity type, e.g. 'contacts'. */
  entity: string;
  /** Literal permission ids, so the #3402 vocabulary screen can see them. */
  viewPerm: string;
  viewAllPerm: string;
}

const PARENTS: Readonly<Record<string, Parent>> = {
  contact: { table: contacts, id: contacts.id, tenantId: contacts.tenantId, deletedAt: contacts.deletedAt, assignedTo: contacts.assignedTo, createdBy: contacts.createdBy, entity: 'contacts', viewPerm: 'contacts.view', viewAllPerm: 'contacts.view_all' },
  deal: { table: deals, id: deals.id, tenantId: deals.tenantId, deletedAt: deals.deletedAt, assignedTo: deals.assignedTo, createdBy: deals.createdBy, entity: 'deals', viewPerm: 'deals.view', viewAllPerm: 'deals.view_all' },
  company: { table: companies, id: companies.id, tenantId: companies.tenantId, deletedAt: companies.deletedAt, assignedTo: companies.assignedTo, createdBy: companies.createdBy, entity: 'companies', viewPerm: 'companies.view', viewAllPerm: 'companies.view_all' },
  task: { table: tasks, id: tasks.id, tenantId: tasks.tenantId, deletedAt: tasks.deletedAt, assignedTo: tasks.assignedTo, createdBy: tasks.createdBy, entity: 'tasks', viewPerm: 'tasks.view', viewAllPerm: 'tasks.view_all' },
  lead: { table: leads, id: leads.id, tenantId: leads.tenantId, deletedAt: leads.deletedAt, assignedTo: leads.assignedTo, createdBy: leads.createdBy, entity: 'leads', viewPerm: 'leads.view', viewAllPerm: 'leads.view_all' },
};

/** True when the caller may see record `entityId` of `entityType` ('contact', 'deal', …, 'note'). */
export async function canSeeAttachmentParent(
  client: DbClient,
  ctx: AuthContext,
  entityType: string,
  entityId: string,
  depth = 0,
): Promise<boolean> {
  if (entityType === 'note') {
    if (depth > 0) return false;
    const [note] = await client
      .select({ entityType: notes.entityType, entityId: notes.entityId })
      .from(notes)
      .where(and(eq(notes.id, entityId), eq(notes.tenantId, ctx.tenantId), isNull(notes.deletedAt)))
      .limit(1);
    if (!note) return false;
    return canSeeAttachmentParent(client, ctx, note.entityType, note.entityId, depth + 1);
  }

  const parent = PARENTS[entityType];
  if (!parent) return ctx.isAdmin || ctx.isSuperAdmin;
  if (!can(ctx, parent.viewPerm)) return false;

  const [row] = await client
    .select({ assignedTo: parent.assignedTo, createdBy: parent.createdBy })
    .from(parent.table)
    .where(and(eq(parent.id, entityId), eq(parent.tenantId, ctx.tenantId), isNull(parent.deletedAt)))
    .limit(1);
  if (!row) return false;
  if (can(ctx, parent.viewAllPerm)) return true;
  if (row.assignedTo === ctx.userId || row.createdBy === ctx.userId) return true;
  return hasRecordGrant(ctx, parent.entity, entityId, 'read');
}
