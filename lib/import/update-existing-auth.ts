/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The AuthContext half of the import "Update existing" rules (finder4 #3); see
 * ./update-existing.ts for the column rules.
 */
import { can, type AuthContext } from '@/lib/auth/middleware';
import { hasRecordGrant } from '@/lib/rbac/record-scope';
import type { OwnedRow, ImportUpdateEntity } from '@/lib/import/update-existing';

/**
 * The PATCH-route rule for one matched record: `<entity>.edit`, then
 * `<entity>.view_all`, the owner columns, or a `write` record grant.
 * Returns null when the update may proceed, else the reason it may not.
 */
export async function importUpdateDenial(
  ctx: AuthContext,
  entity: ImportUpdateEntity,
  row: OwnedRow,
): Promise<string | null> {
  if (!can(ctx, `${entity}.edit`)) return `updating existing ${entity} needs ${entity}.edit`;
  if (can(ctx, `${entity}.view_all`)) return null;
  if (row.assignedTo === ctx.userId || row.createdBy === ctx.userId) return null;
  if (await hasRecordGrant(ctx, entity, row.id, 'write')) return null;
  return `the matching record belongs to another user, not updated`;
}
