/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Shared single-row restore for the trash.
 *
 * `PATCH /api/tenant/trash` used to carry the whole restore inline and restored
 * exactly one row. #465's bulk restore needs the same row work for N rows with
 * partial-failure results, so the sequence lives here and both entry points
 * call it. Per-row permission stays with the caller (the route asks
 * `requirePerm` for one row and `can` per item for many) because the two entry
 * points answer a denial differently: a 403 for the single shape, a per-item
 * `denied` result for the bulk one.
 */
import { and, eq, isNotNull, sql, type Column } from 'drizzle-orm';
import type { AnyPgTable, PgColumn } from 'drizzle-orm/pg-core';
import type { AuthContext } from '@/lib/auth/middleware';
import { ownerScope } from '@/lib/api/owner-scope';
import { contacts, deals, tasks, companies, leads, projects, tenants } from '@/drizzle/schema';
import { setIncludeDeleted } from '@/lib/db/rls';
import { concurrencyGuard } from '@/lib/api/concurrency';
import type { db as dbType } from '@/drizzle/db';
import { lockTenantRow } from '@/lib/db/tenant-lock';

/** Cap for one bulk restore request; the sibling bulk routes use the same 500. */
export const MAX_BULK_RESTORE = 500;

/** The four columns PATCH/DELETE address dynamically across trash tables. */
type TrashTable = AnyPgTable & {
  id: PgColumn;
  tenantId: PgColumn;
  deletedAt: PgColumn;
  updatedAt: PgColumn;
};

/**
 * One entry per `resource_type`, holding the relation PATCH restores through, the
 * permission that restore needs, and the row rule for the entity.
 *
 * Before #2716 this map was only the relation, and a single
 * `requirePerm(ctx, 'contacts.edit')` answered for all six types — so holding a
 * contacts permission let a caller restore a deal, a company or a project. Each
 * type now asks the permission its own record route asks for.
 *
 * `scope` is absent where there is nothing to scope on, and that is a documented
 * gap rather than an oversight: `companies.view_all` is defined
 * (`lib/permissions/definitions.ts:43`) and enforced nowhere (#2597), and the
 * catalogue has no `projects.*` id at all, so `projects` keeps the gate this
 * route already used instead of losing it.
 */
export interface TrashTableEntry {
  table: TrashTable;
  restorePerm: string;
  scope?: { viewAll: string; columns: { assignedTo: Column; createdBy: Column } };
}

export const TRASH_TABLES: Record<string, TrashTableEntry> = {
  contact: { table: contacts, restorePerm: 'contacts.edit', scope: { viewAll: 'contacts.view_all', columns: contacts } },
  company: { table: companies, restorePerm: 'companies.edit' },
  deal: { table: deals, restorePerm: 'deals.edit', scope: { viewAll: 'deals.view_all', columns: deals } },
  lead: { table: leads, restorePerm: 'leads.edit', scope: { viewAll: 'leads.view_all', columns: leads } },
  task: { table: tasks, restorePerm: 'tasks.edit', scope: { viewAll: 'tasks.view_all', columns: tasks } },
  project: { table: projects, restorePerm: 'contacts.edit' },
};

/** The row rule for a type, or nothing for the two entities that have none. */
export function trashScope(ctx: AuthContext, resourceType: string) {
  const scope = TRASH_TABLES[resourceType]?.scope;
  return scope ? ownerScope(ctx, scope.viewAll, scope.columns) : undefined;
}

export type RestoreRowStatus = 'restored' | 'not-found' | 'stale' | 'failed';

export interface RestoreRowOutcome {
  status: RestoreRowStatus;
  error?: string;
}

/**
 * Restore one tombstoned row in its own RLS-armed transaction.
 *
 * Throws on a database error (the single-row route lets that reach `apiError`,
 * exactly as before); the bulk caller catches per item and reports `failed`.
 */
export async function restoreTrashRow(
  db: typeof dbType,
  ctx: AuthContext,
  resourceType: string,
  id: string,
): Promise<RestoreRowOutcome> {
  const entry = TRASH_TABLES[resourceType];
  if (!entry) return { status: 'failed', error: `Invalid resource_type: ${resourceType}` };

  const table = entry.table;
  // A restore is an edit, so it takes the same row rule `deals/[id]` and
  // `tasks/[id]` answer 404 on. Without it a `sales_rep` un-deleted any row in
  // the workspace by id — and re-incremented the tenant's plan counter below
  // while doing so.
  const mine = trashScope(ctx, resourceType);

  const updateData: Partial<typeof contacts.$inferInsert> = { deletedAt: null, deletedBy: null, updatedAt: new Date() };
  if (resourceType === 'contact') updateData.isArchived = false;

  // The restore reads the tombstoned row and writes through RLS-armed
  // policies (migration 0145), so the GUC must be set INSIDE the transaction
  // that does the work — SET LOCAL scopes it to the tx and clears at
  // COMMIT/ROLLBACK, and the transaction's connection is the one that runs
  // both the SELECT (USING) and the UPDATE (WITH CHECK). A session-scoped
  // setIncludeDeleted() on the outer db client would not carry into the tx.
  return db.transaction(async (tx): Promise<RestoreRowOutcome> => {
    await setIncludeDeleted(tx);
    // restoring a contact bumps the tenant counter: same lock order as every contact writer
    if (resourceType === 'contact') await lockTenantRow(tx, ctx.tenantId);

    const [current] = await tx
      .select({ updatedAt: table.updatedAt })
      .from(table)
      .where(and(eq(table.id, id), eq(table.tenantId, ctx.tenantId), isNotNull(table.deletedAt), mine))
      .limit(1);

    if (!current) return { status: 'not-found' };

    // Resolve the concurrency guard from the pre-tx read, then run the guarded
    // restore + tenant-counter re-increment atomically (H7). If the guarded
    // update matches 0 rows the tx reports `stale` and the counter is not
    // bumped. concurrencyGuard's loose-table overload is typed
    // PgTableWithColumns<any>, which no any-free shape can satisfy structurally
    // (its enableRLS/index members), so the dynamic table is handed over
    // through `never`. Runtime behavior is unchanged: the guard only reads
    // table.updatedAt.
    const guard = concurrencyGuard(table as never, current.updatedAt as Date | string | null | undefined);
    const conditions = [eq(table.id, id), eq(table.tenantId, ctx.tenantId), isNotNull(table.deletedAt), mine];
    if (guard) conditions.push(guard);

    const [restored] = await tx
      .update(table)
      .set(updateData)
      .where(and(...conditions))
      .returning({ id: table.id });

    if (!restored) return { status: 'stale' };

    // Re-increment the tenant counter for the restored resource.
    if (resourceType === 'contact') {
      await tx.update(tenants)
        .set({ currentContacts: sql`${tenants.currentContacts} + 1` })
        .where(eq(tenants.id, ctx.tenantId));
    } else if (resourceType === 'deal') {
      await tx.update(tenants)
        .set({ currentDeals: sql`${tenants.currentDeals} + 1` })
        .where(eq(tenants.id, ctx.tenantId));
    }

    return { status: 'restored' };
  });
}
