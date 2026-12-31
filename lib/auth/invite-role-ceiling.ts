/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #5 — an inviter may not invite at a role above their own.
 *
 * `POST /api/tenant/invite/send` needed only `team.invite`, which the default
 * `manager` role has, and stored any existing role slug, `admin` included.
 * `accept-invite` then granted it as stored. Any manager could make a second
 * address they own a workspace admin, while direct role changes were admin-only.
 *
 * The ceiling, checked when the invitation is sent (or re-sent, which rewrites
 * its role) and again when it is accepted, against the inviter's role at that
 * moment:
 *  - the `admin` role, or any role holding `all`, needs a signed-in admin (not an
 *    API key);
 *  - otherwise an admin may grant any role, and anyone else only a role whose
 *    granted permissions are a subset of their own.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { roles, tenantMembers, users } from '@/drizzle/schema';
import type { RlsTransaction } from '@/lib/db/rls';
import { isMockClient } from '@/lib/db/rls-client';

export interface RoleGranter {
  roleSlug: string;
  isAdmin: boolean;
  isSuperAdmin?: boolean;
  permissions: Record<string, boolean>;
  authMethod?: 'jwt' | 'api_key';
}

export interface GrantedRole {
  slug: string;
  permissions: unknown;
}

function grantedPermissions(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).filter(([, v]) => v === true).map(([k]) => k);
}

export function isAdminLevelRole(role: GrantedRole): boolean {
  return role.slug === 'admin' || grantedPermissions(role.permissions).includes('all');
}

/** null when the grant is allowed, otherwise the reason for a 403. */
export function inviteRoleCeilingDenial(granter: RoleGranter, role: GrantedRole): string | null {
  const granterIsAdmin = granter.isAdmin || granter.isSuperAdmin === true;
  if (isAdminLevelRole(role)) {
    if (!granterIsAdmin) return 'Only a workspace admin can invite someone as an admin';
    if (granter.authMethod === 'api_key') return 'Inviting an admin requires a signed-in admin, not an API key';
    return null;
  }
  if (granterIsAdmin || granter.permissions['all'] === true) return null;
  const missing = grantedPermissions(role.permissions).filter((p) => granter.permissions[p] !== true);
  if (missing.length > 0) {
    return `You can't invite someone at a role with permissions you don't have (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', …' : ''})`;
  }
  return null;
}

async function withUsersLookup<T>(tx: RlsTransaction, fn: () => Promise<T>): Promise<T> {
  if (isMockClient(tx)) return fn();
  await tx.execute(sql`SELECT set_config('app.auth_lookup', 'true', true)`);
  try {
    return await fn();
  } finally {
    await tx.execute(sql`SELECT set_config('app.auth_lookup', '', true)`).catch(() => {});
  }
}

/**
 * The inviter's authority in `tenantId` now (for the accept-time re-check):
 * their live active membership and its role's permissions, or super-admin.
 * null when they have neither, i.e. they can no longer grant anything.
 */
export async function readInviterAuthority(
  tx: RlsTransaction,
  tenantId: string,
  inviterId: string | null,
): Promise<RoleGranter | null> {
  if (!inviterId) return null;
  const [m] = await tx
    .select({ roleSlug: tenantMembers.roleSlug, permissions: roles.permissions })
    .from(tenantMembers)
    .leftJoin(roles, eq(roles.id, tenantMembers.roleId))
    .where(and(
      eq(tenantMembers.tenantId, tenantId),
      eq(tenantMembers.userId, inviterId),
      eq(tenantMembers.status, 'active'),
      isNull(tenantMembers.deletedAt),
    ))
    .limit(1);
  if (m) {
    const perms = (m.permissions && typeof m.permissions === 'object' ? m.permissions : {}) as Record<string, boolean>;
    return { roleSlug: m.roleSlug ?? '', isAdmin: m.roleSlug === 'admin', permissions: perms };
  }
  // A super admin sends invitations without being a member, and accept runs in
  // the invitee's tenant context, where no `users` policy admits another
  // non-member's row (read_self, tenant_member_read and super_admin_read all
  // miss), so every super-admin invitation was refused. Read the one flag under
  // the SELECT-only `users_auth_lookup` arm (0088), closed again in `finally`
  // so it cannot authorise a later statement in this transaction.
  const [u] = await withUsersLookup(tx, () => tx
    .select({ isSuperAdmin: users.isSuperAdmin })
    .from(users)
    .where(and(eq(users.id, inviterId), isNull(users.deletedAt)))
    .limit(1));
  if (u?.isSuperAdmin) return { roleSlug: '', isAdmin: true, isSuperAdmin: true, permissions: {} };
  return null;
}
