/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Shared rules for CSV import "Update existing" (finder4 #3).
 *
 * An import update used to write EVERY column from `mapped.x || null` (or a
 * default), so a two-column file blanked phone, company, notes, tags, score and
 * status on every matched record, and a field the role may not write (stripped
 * by the field gate, so absent from `mapped`) was cleared instead of kept. It
 * also matched any owner's record by email.
 *
 * The rules every importer now follows:
 *  - The UPDATE sets only columns the file maps AND the row fills. The mappers
 *    drop empty cells (`if (dbCol && val)`), so an explicitly empty cell means
 *    "leave unchanged", the same as a column the file does not have. A present
 *    value that fails validation (an unknown status, a negative value) is also
 *    left unchanged; it never falls back to a default on an update.
 *  - Fields the role's field_permissions strip are absent, so they are kept.
 *  - A match the caller could not edit through the record's PATCH route
 *    (`<entity>.edit`, then owner / `view_all` / write grant) is skipped with a
 *    reason instead of updated (see ./update-existing-auth.ts; this file stays
 *    free of AuthContext so the contact-import worker can use it).
 *  - `assigned_to` must name an active member of the workspace.
 */
import { hasActiveMembership } from '@/lib/auth/api-key-membership';
import type { DbClient } from '@/drizzle/db';

/** Drop the keys whose value is `undefined`, so an UPDATE never touches them. */
export function presentOnly<T extends Record<string, unknown>>(patch: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

export interface OwnedRow {
  id: string;
  assignedTo: string | null;
  createdBy: string | null;
}

export type ImportUpdateEntity = 'leads' | 'contacts' | 'tasks';

/**
 * Owner-only rule for callers that hold no AuthContext (the contact-import
 * queue worker): only records the importing user owns are updated.
 */
export function ownerOnlyUpdateDenial(userId: string) {
  return async (row: OwnedRow): Promise<string | null> =>
    row.assignedTo === userId || row.createdBy === userId
      ? null
      : 'the matching record belongs to another user, not updated';
}

/**
 * Memoised "is this user an active member of the tenant" check, for the
 * `assigned_to` / `owner` column. One lookup per distinct id per import; a
 * value that is not a uuid is refused without a query.
 */
export function memoAssigneeCheck(lookup: (userId: string) => Promise<boolean>) {
  const cache = new Map<string, boolean>();
  return async (userId: string): Promise<boolean> => {
    const hit = cache.get(userId);
    if (hit !== undefined) return hit;
    const ok = UUID_RE.test(userId) && await lookup(userId);
    cache.set(userId, ok);
    return ok;
  };
}

/** The membership lookup on a tenant-bound client (lib/auth/api-key-membership). */
export function assigneeChecker(tx: DbClient, tenantId: string) {
  return memoAssigneeCheck((userId) => hasActiveMembership(tx, tenantId, userId));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
