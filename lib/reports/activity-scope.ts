/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Owner scope for bulk reads of `activities` (reports and exports).
 *
 * `activities` has no owner column: each row names its parent record through
 * the polymorphic `entity_type`/`entity_id` pair, plus the actor in `user_id`.
 * So a bulk read borrows each parent's rule. A caller sees an activity when
 * they performed it, or when its parent is a record they can open: one whose
 * `<entity>.view_all` they hold, or one assigned to or created by them
 * (`ownerScope`). An activity on any other kind of record (tickets, quotes,
 * ...) is visible only to its actor, unless the caller holds every
 * `view_all` right, in which case nothing is narrowed.
 *
 * The activity feed (`app/api/tenant/activities/route.ts`) answers a named
 * record with that record's rule in the same way; this applies the rule per
 * row, for a read that names no record.
 */
import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { activities, companies, contacts, deals, leads, tasks } from '@/drizzle/schema';
import { can, type AuthContext } from '@/lib/auth/middleware';
import { ownerScope } from '@/lib/api/owner-scope';

const ACTIVITY_PARENTS = [
  { entityTypes: ['contact', 'contacts'], table: contacts, viewAll: 'contacts.view_all' },
  { entityTypes: ['deal', 'deals'], table: deals, viewAll: 'deals.view_all' },
  { entityTypes: ['lead', 'leads'], table: leads, viewAll: 'leads.view_all' },
  { entityTypes: ['task', 'tasks'], table: tasks, viewAll: 'tasks.view_all' },
  { entityTypes: ['company', 'companies'], table: companies, viewAll: 'companies.view_all' },
] as const;

/** `undefined` when the caller may read every activity of the tenant. */
export function activityOwnerScope(ctx: AuthContext): SQL | undefined {
  if (ACTIVITY_PARENTS.every((p) => can(ctx, p.viewAll))) return undefined;
  const visible: SQL[] = [eq(activities.userId, ctx.userId)];
  for (const p of ACTIVITY_PARENTS) {
    const ofType = inArray(activities.entityType, [...p.entityTypes]);
    const owner = ownerScope(ctx, p.viewAll, p.table);
    visible.push(owner
      ? and(ofType, sql`${activities.entityId} in (select ${p.table.id} from ${p.table} where ${p.table.tenantId} = ${ctx.tenantId} and ${owner})`)!
      : ofType);
  }
  return or(...visible)!;
}
