/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Tenant "2FA required" policy: the sign-in lookup. The decision itself is
 * pure and lives in lib/auth/two-factor-enrollment.ts.
 */
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { tenantMembers, tenants, users } from '@/drizzle/schema';
import { withUserContext, type RlsTransaction } from '@/lib/db/rls';
import { requiresTwoFactorEnrollment } from '@/lib/auth/two-factor-enrollment';

export interface TwoFactorPolicyUser {
  id: string;
  totpEnabled: boolean | null;
  isSuperAdmin: boolean | null;
}

/**
 * Whether this password sign-in must get an enrollment-only session.
 *
 * The tenant is the one requireAuth will put the session in: the active
 * membership matching users.last_tenant_id, else the oldest active one. The
 * read is scoped to the proven user (the password was just verified), the
 * same context requireAuth uses for this join; `tenants` is readable by all.
 *
 * A failed lookup throws, so the caller answers 500 instead of issuing a full
 * session the tenant's policy may forbid. Pass `tx` when the caller already
 * holds a transaction scoped to this user (password reset).
 */
export async function loginRequiresTwoFactorEnrollment(user: TwoFactorPolicyUser, tx?: RlsTransaction): Promise<boolean> {
  if (user.totpEnabled === true || user.isSuperAdmin === true) return false;
  const read = async (t: RlsTransaction) =>
    await t.select({ settings: tenants.settings })
      .from(tenantMembers)
      .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(and(eq(tenantMembers.userId, user.id), eq(tenantMembers.status, 'active')))
      .orderBy(
        desc(sql`(${tenantMembers.tenantId} = ${users.lastTenantId})::int`),
        asc(tenantMembers.createdAt),
      )
      .limit(1);
  const [row] = tx ? await read(tx) : await withUserContext(user.id, read);
  return requiresTwoFactorEnrollment({
    tenantSettings: row?.settings,
    totpEnabled: user.totpEnabled,
    isSuperAdmin: user.isSuperAdmin,
  });
}
