/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Who a scheduled report runs as, and who it may be sent to.
 *
 * A scheduled report emails an export of a whole entity on a timer. It used to
 * need only `reports.create` to set up, and the cron ran the export with no
 * owner scope and no field projection, mailing it to any address the creator
 * typed. A role without `contacts.export` or `contacts.view_all` could have the
 * full customer list sent to an outside inbox every hour, and the schedule kept
 * running after the creator left the workspace (finder2 report, finding 1).
 *
 * The rules this module carries:
 *  - creating or editing a schedule needs the entity's export permission, the
 *    same one the interactive export route checks;
 *  - at delivery the report runs as its creator: an `AuthContext` rebuilt from
 *    their live membership, so `ownerScope` and `enforceFieldRead` apply exactly
 *    as they would on the creator's own Export button. A creator who is no
 *    longer an active member, or lost the permission, gets no delivery;
 *  - recipients are capped and must be the emails of active workspace members.
 *    There is no "external recipients" setting: sending a CRM export outside
 *    the workspace is what the interactive export cannot do either.
 */
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { withTenantDb } from '@/lib/db';
import { NO_USER_SENTINEL } from '@/lib/db/rls';
import { companies, contacts, deals, roles, tasks, tenantMembers, users } from '@/drizzle/schema';
import { can, type AuthContext } from '@/lib/auth/middleware';
import { ownerScope } from '@/lib/api/owner-scope';
import { enforceFieldRead } from '@/lib/rbac/enforce';
import {
  SCHEDULED_REPORT_EXPORT_PERMISSION,
  SCHEDULED_REPORT_VIEW_ALL_PERMISSION,
  normalizeEmail,
  type ScheduledReportType,
} from '@/lib/reports/scheduled-report-recipients';

const OWNER_COLUMNS = { contacts, deals, tasks, companies } as const;

/** Whether `ctx` holds the export permission for this report type. */
export function canExportReportType(ctx: AuthContext, type: ScheduledReportType): boolean {
  return can(ctx, SCHEDULED_REPORT_EXPORT_PERMISSION[type]);
}

/**
 * The `scope` and `project` options for `generateExportData`, the same pair
 * the interactive export routes pass (contacts/export, deals/export).
 */
export function exportAccessFor(ctx: AuthContext, type: ScheduledReportType): {
  scope: SQL | undefined;
  project: (data: Record<string, unknown>[]) => Promise<Record<string, unknown>[]>;
} {
  return {
    scope: ownerScope(ctx, SCHEDULED_REPORT_VIEW_ALL_PERMISSION[type], OWNER_COLUMNS[type]),
    project: (data) => enforceFieldRead(ctx, type, data),
  };
}

/**
 * The creator's `AuthContext` for this tenant, built from the live membership
 * the same way `requireAuth` builds it on a cache miss
 * (lib/auth/middleware.ts). `null` when the user is not an active member.
 */
export async function loadMemberContext(tenantId: string, userId: string | null | undefined): Promise<AuthContext | null> {
  if (!userId) return null;
  const row = await withTenantDb(tenantId, NO_USER_SENTINEL, async (tx) => {
    const [r] = await tx
      .select({
        userId: tenantMembers.userId,
        roleSlug: tenantMembers.roleSlug,
        permissions: sql<Record<string, boolean>>`COALESCE(${roles.permissions}, '{}'::jsonb)`,
        email: users.email,
        fullName: users.fullName,
      })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .leftJoin(roles, eq(roles.id, tenantMembers.roleId))
      .where(and(
        eq(tenantMembers.tenantId, tenantId),
        eq(tenantMembers.userId, userId),
        eq(tenantMembers.status, 'active'),
        isNull(tenantMembers.deletedAt),
      ))
      .limit(1);
    return r;
  });
  if (!row) return null;
  const roleSlug = row.roleSlug || '';
  return {
    userId: row.userId,
    tenantId,
    roleSlug,
    permissions: (row.permissions as Record<string, boolean> | null) ?? {},
    isAdmin: roleSlug === 'admin',
    // A tenant member row never grants the platform role; a scheduled report
    // is always bounded by the creator's tenant permissions.
    isSuperAdmin: false,
    user: { id: row.userId, email: row.email, full_name: row.fullName, is_super_admin: false },
  };
}

/** Lower-cased emails of the tenant's active members. */
export async function activeMemberEmails(tenantId: string): Promise<Set<string>> {
  const rows = await withTenantDb(tenantId, NO_USER_SENTINEL, async (tx) =>
    tx
      .select({ email: users.email })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(and(
        eq(tenantMembers.tenantId, tenantId),
        eq(tenantMembers.status, 'active'),
        isNull(tenantMembers.deletedAt),
      )));
  return new Set(rows.map((r) => normalizeEmail(String(r.email ?? ''))).filter(Boolean));
}
