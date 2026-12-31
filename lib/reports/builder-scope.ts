/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Row and field rules for the report builder (app/api/tenant/reports/builder),
 * finder2 #3. Kept out of the route so the route stays under the file-size cap.
 */
import { sql, type SQL } from 'drizzle-orm';
import { companies, contacts, deals, leads, tasks } from '@/drizzle/schema';
import type { AuthContext } from '@/lib/auth/middleware';
import { ownerScope } from '@/lib/api/owner-scope';
import { notArchived } from '@/lib/api/deals-archive-filter';
import { activityOwnerScope } from '@/lib/reports/activity-scope';

/** Public dimension id → the column it actually lives in, where they differ. */
export const GROUP_COLUMN_ALIAS: Record<string, string> = {
  size: 'company_size',
  type: 'event_type',
};

/** Entities whose rows carry an owner and field rules (`<entity>.view_all`). */
const OWNED_TABLES = { contacts, deals, tasks, companies, leads } as const;

/** The field a dimension id reads, for the field-permission check. */
export function builderDimensionField(dimension: string): string {
  if (dimension === 'created_at_month' || dimension === 'created_at_week') return 'created_at';
  if (dimension === 'close_date_month') return 'close_date';
  return GROUP_COLUMN_ALIAS[dimension] ?? dimension;
}

/**
 * Finder2 #3: the narrowing each entity's own list applies. Quotes, invoices
 * and tickets have no `view_all` right and stay tenant-wide, as their lists are.
 */
export function builderVisibilityConditions(ctx: AuthContext, entity: string): SQL[] {
  const out: SQL[] = [];
  const table = OWNED_TABLES[entity as keyof typeof OWNED_TABLES];
  if (table) {
    const scope = ownerScope(ctx, `${entity}.view_all`, table);
    if (scope) out.push(scope);
  }
  if (entity === 'activities') {
    const scope = activityOwnerScope(ctx);
    if (scope) out.push(scope);
  }
  if (entity === 'contacts') out.push(sql`${contacts.isArchived} = false`);
  if (entity === 'deals') out.push(notArchived());
  return out;
}

/** The builder entities that carry field rules and an owner. */
export const BUILDER_OWNED_ENTITIES: ReadonlySet<string> = new Set(Object.keys(OWNED_TABLES));
