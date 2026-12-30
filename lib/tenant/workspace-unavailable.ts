/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Data for the "workspace unavailable" page (app/auth/workspace-unavailable)
 * and the workspace switch it offers. The page lock in lib/tenant/context.ts
 * sends a user there when the workspace it resolves is suspended, cancelled or
 * soft-deleted (lib/tenant/workspace-lock.ts).
 *
 * The current workspace is picked exactly as requireTenantCtx and requireAuth
 * pick it: the user's active memberships, `users.last_tenant_id` first, then
 * the oldest membership. Switching sets `last_tenant_id`, which both read.
 * Reads and the update run under withUserContext, so only the user's own
 * memberships and row are reachable.
 */
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { tenantMembers, tenants, users } from '@/drizzle/schema';
import { withUserContext } from '@/lib/db/rls';
import { isEntityId } from '@/lib/id';
import { canSwitchToWorkspace, workspaceLock, type WorkspaceLock } from '@/lib/tenant/workspace-lock';

export interface UnavailableWorkspaceView {
  /** The workspace the user lands in, and why it is locked (null: it is not). */
  current: { name: string; lock: WorkspaceLock } | null;
  /** Other workspaces of the user that are not suspended, cancelled or deleted. */
  others: Array<{ id: string; name: string }>;
}

export async function loadUnavailableWorkspaceView(userId: string): Promise<UnavailableWorkspaceView> {
  const rows = await withUserContext(userId, (tx) => tx
    .select({
      id: tenantMembers.tenantId,
      name: tenants.name,
      status: tenants.status,
      deletedAt: tenants.deletedAt,
      trialEndsAt: tenants.trialEndsAt,
    })
    .from(users)
    .innerJoin(tenantMembers, and(eq(tenantMembers.userId, users.id), eq(tenantMembers.status, 'active')))
    .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
    .where(eq(users.id, userId))
    .orderBy(desc(sql`${tenantMembers.tenantId} = ${users.lastTenantId}`), asc(tenantMembers.createdAt))
    .limit(50));

  const [first, ...rest] = rows;
  return {
    current: first ? { name: first.name, lock: workspaceLock(first) } : null,
    others: rest.filter(canSwitchToWorkspace).map((r) => ({ id: r.id, name: r.name })),
  };
}

/**
 * Make `tenantId` the user's workspace. Refused (false) unless the user is an
 * active member and the workspace is not suspended, cancelled or deleted.
 */
export async function switchToWorkspace(userId: string, tenantId: string): Promise<boolean> {
  if (!isEntityId(tenantId)) return false;
  return withUserContext(userId, async (tx) => {
    const [target] = await tx
      .select({ status: tenants.status, deletedAt: tenants.deletedAt })
      .from(tenantMembers)
      .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
      .where(and(eq(tenantMembers.userId, userId), eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.status, 'active')))
      .limit(1);
    if (!target || !canSwitchToWorkspace(target)) return false;
    await tx.update(users).set({ lastTenantId: tenantId }).where(eq(users.id, userId));
    return true;
  });
}
