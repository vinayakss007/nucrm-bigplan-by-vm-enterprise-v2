/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The non-admin roles every new workspace gets, seeded from the one permission
 * source, `DEFAULT_ROLE_PERMISSIONS` in lib/permissions/definitions.ts.
 *
 * Signup (lib/auth/api-handlers.ts), first-run setup (app/api/setup/create-admin)
 * and super-admin provisioning (lib/tenants/provision.ts) each used to write a
 * hand copy of a nine-key sales_rep set that granted no lead, company, ticket,
 * quote or meeting access and carried `tasks.manage`, an id no route checks.
 * Migration 0171 brings existing workspaces up to the same sets.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { roles } from '@/drizzle/schema';
import type { RlsTransaction } from '@/lib/db/rls';
import { DEFAULT_ROLE_PERMISSIONS } from '@/lib/permissions/definitions';

export interface DefaultTenantRole {
  slug: 'manager' | 'sales_rep' | 'viewer';
  name: string;
  sortOrder: number;
  permissions: Record<string, boolean>;
}

/** Admin (sort 0, `{ all: true }`) is created by each caller, because it needs the id. */
export const DEFAULT_TENANT_ROLES: readonly DefaultTenantRole[] = [
  { slug: 'manager', name: 'Manager', sortOrder: 1, permissions: DEFAULT_ROLE_PERMISSIONS['manager']! },
  { slug: 'sales_rep', name: 'Sales Representative', sortOrder: 2, permissions: DEFAULT_ROLE_PERMISSIONS['sales_rep']! },
  { slug: 'viewer', name: 'Viewer', sortOrder: 3, permissions: DEFAULT_ROLE_PERMISSIONS['viewer']! },
];

/**
 * Create each default role the tenant does not have yet. A live role with the
 * same slug is left exactly as it is, so a re-run (or a workspace an admin has
 * already customised) is a no-op. The caller owns the transaction and must have
 * set the tenant RLS context on it.
 */
export async function ensureDefaultTenantRoles(tx: RlsTransaction, tenantId: string): Promise<void> {
  const existing = await tx
    .select({ slug: roles.slug })
    .from(roles)
    .where(and(
      eq(roles.tenantId, tenantId),
      inArray(roles.slug, DEFAULT_TENANT_ROLES.map((r) => r.slug)),
      isNull(roles.deletedAt),
    ));
  const have = new Set(existing.map((r) => r.slug));
  const missing = DEFAULT_TENANT_ROLES.filter((r) => !have.has(r.slug));
  if (missing.length === 0) return;
  await tx.insert(roles).values(missing.map((r) => ({
    tenantId,
    slug: r.slug,
    name: r.name,
    isSystem: false,
    sortOrder: r.sortOrder,
    permissions: { ...r.permissions },
  }))).onConflictDoNothing(); // a concurrent seed of the same slug already won
}
