/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * requireAuth's per-request re-checks of a cached session, and the membership
 * plus workspace-state read they share with the API-key path. Split out of
 * lib/auth/middleware.ts (file-size guard) when the workspace liveness and
 * 2FA-deadline checks were added (audit 2026-12-30, findings 3 and 9).
 */
import { tenants, users, sessions, tenantMembers, roles } from '@/drizzle/schema';
import { eq, and, gt, sql } from 'drizzle-orm';
import { withUserContext } from '@/lib/db/rls';
import type { TenantAccessState } from '@/lib/auth/tenant-access';
import type { AuthContext } from '@/lib/auth/middleware';

/**
 * Audit 2026-12-30 findings 3 and 9: the workspace state and the user's TOTP
 * flag, read with the membership on every request (never cached), so a
 * suspension, an expired trial or a passed 2FA deadline applies at once.
 */
// A function, not a constant: the columns are read at call time, not at import.
export function tenantAccessColumns() {
  return {
    tenantStatus: tenants.status,
    tenantDeletedAt: tenants.deletedAt,
    trialEndsAt: tenants.trialEndsAt,
    twoFactor: sql`${tenants.settings} -> 'login_policy' -> 'two_factor'`,
    totpEnabled: users.totpEnabled,
  };
}

export function toTenantAccessState(row: { tenantStatus?: string | null; tenantDeletedAt?: Date | null; trialEndsAt?: Date | null; twoFactor?: unknown; totpEnabled?: boolean | null }): TenantAccessState {
  return { status: row.tenantStatus, deletedAt: row.tenantDeletedAt, trialEndsAt: row.trialEndsAt, twoFactor: row.twoFactor, totpEnabled: row.totpEnabled };
}

type UserTx = Parameters<Parameters<typeof withUserContext>[1]>[0];

/** Membership of `userId` in `tenantId` plus the tenant access state. Run under the proven user's context. */
export async function readMembershipAccess(tx: UserTx, userId: string, tenantId: string) {
  const [row] = await tx.select({
    status: tenantMembers.status,
    roleSlug: tenantMembers.roleSlug,
    roleId: tenantMembers.roleId,
    ...tenantAccessColumns(),
  })
    .from(tenantMembers)
    .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
    .innerJoin(users, eq(users.id, tenantMembers.userId))
    .where(and(eq(tenantMembers.userId, userId), eq(tenantMembers.tenantId, tenantId)))
    .limit(1);
  return row;
}

/**
 * Decide whether a cached auth context may still be trusted.
 *
 * The cached context carries tenantId, roleSlug, permissions and the admin
 * flags, with a TTL measured in minutes. Re-checking only that the session row
 * still exists — which is all this used to do — meant an authorization change
 * did not take effect until the entry expired: revoking a member's access, or
 * downgrading their role, left them with their previous tenant and permissions
 * across every route for the rest of the TTL, and `setTenantContext` kept
 * setting the RLS GUCs to the old tenant.
 *
 * So the membership itself is re-checked, not just the session. This costs one
 * additional indexed lookup on the cache-hit path; that is the price of
 * revocation taking effect immediately.
 *
 * Residual gap, deliberately not closed here: editing the permissions *on an
 * existing role in place* leaves roleSlug unchanged and is therefore still
 * served from cache until the TTL expires. Closing that needs a version stamp
 * on the role, which is a schema change.
 *
 * Returns `false` when the cached context is stale, otherwise the live tenant
 * access state (null for super admins).
 */
export async function isCachedContextStillAuthorized(
  tokenHash: string,
  cached: AuthContext
): Promise<false | { access: TenantAccessState | null }> {
  // The JWT was signature-verified before this context was cached, so
  // cached.userId is a proven identity. Scope every read below to it:
  // without a context the fail-closed RLS policies match zero rows, so a
  // valid session looks expired and an active membership looks missing.
  return withUserContext(cached.userId, async (tx) => {
    const sessionExists = await tx.select({ count: sql`count(*)` })
      .from(sessions)
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())));

    if (!(Number(sessionExists[0]?.count) > 0)) return false;

    // Super admins have no tenant_members row to validate against, but the
    // flag itself must still be re-read: requireAuth grants this connection the
    // platform RLS bypass from cached.isSuperAdmin, so a cached truth would let
    // a demoted admin keep platform-wide access for the rest of the TTL.
    if (cached.isSuperAdmin) {
      const [liveAdmin] = await tx.select({ isSuperAdmin: users.isSuperAdmin })
        .from(users)
        .where(eq(users.id, cached.userId))
        .limit(1);
      return liveAdmin?.isSuperAdmin === true ? { access: null } : false;
    }

    const membership = await readMembershipAccess(tx, cached.userId, cached.tenantId);

    if (!membership || membership.status !== 'active') return false;

    // A role change must invalidate the cached permission set.
    if ((membership.roleSlug ?? '') !== cached.roleSlug) return false;

    // #1836: detect in-place permission edits (same roleSlug but permissions
    // object changed). The role's `updated_at` serves as a cheap version stamp:
    // if it advanced past what was cached, the permission set may have changed.
    //
    // Treat a missing stamp (roleVersion null/undefined) as 0 rather than
    // skipping the check. Contexts cached before this stamp existed (e.g. across
    // a deploy) or by any path that didn't set it would otherwise NEVER be
    // re-validated against the current role and could serve stale permissions
    // for the full cache TTL. With `0`, the first hit after such a context is
    // cached re-validates against the live role.updatedAt (which is > 0),
    // refreshing it once, after which it carries a proper numeric stamp.
    if (membership.roleId) {
      const cachedVersion = cached.roleVersion ?? 0;
      const [role] = await tx.select({ updatedAt: roles.updatedAt })
        .from(roles)
        .where(eq(roles.id, membership.roleId))
        .limit(1);
      const currentVersion = role?.updatedAt ? new Date(role.updatedAt).getTime() : 0;
      if (currentVersion > cachedVersion) return false;
    }
    return { access: toTenantAccessState(membership) };
  });
}
