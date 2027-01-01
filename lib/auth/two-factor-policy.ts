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
import type { NextResponse } from 'next/server';
import { isMockClient, withTenantContext, withUserContext, type RlsTransaction } from '@/lib/db/rls';
import {
  needsRequiredSinceStamp, twoFactorDisabledByPolicyResponse, twoFactorEnforcement, twoFactorPolicyStatus,
  type TwoFactorPolicyStatus,
} from '@/lib/auth/two-factor-enrollment';

export interface TwoFactorPolicyUser {
  id: string;
  totpEnabled: boolean | null;
  isSuperAdmin: boolean | null;
}

const NOT_APPLICABLE: TwoFactorPolicyStatus = { applies: false, enroll: false, deadline: null };

/**
 * Persist two_factor.required_since = now() on a 'required' policy that has
 * none (saved before the login-policy route stamped it), and return the
 * settings with the stamp in place.
 *
 * One idempotent UPDATE: the WHERE re-checks that enforcement is still
 * 'required' and the key is still absent, so concurrent sign-ins stamp once
 * and a later re-save by an admin is never overwritten. `tenants` updates are
 * confined to app.current_tenant by the 0152 trigger, so the statement runs
 * with the tenant pinned transaction-locally and the caller's value is put
 * back afterwards (the reset route keeps using its transaction). The caller
 * must already carry app.current_user (tenants_authenticated_update) and must
 * have proven the user is an active member of `tenantId`.
 */
export async function stampTwoFactorRequiredSince(tx: RlsTransaction, tenantId: string, settings: unknown): Promise<unknown> {
  if (!needsRequiredSinceStamp(settings) || isMockClient(tx)) return settings;
  const prev = await tx.execute(sql`SELECT current_setting('app.current_tenant', true) AS prev`);
  const prevTenant = String((prev.rows[0] as { prev?: string | null } | undefined)?.prev ?? '');
  await tx.execute(sql`SELECT set_config('app.current_tenant', ${tenantId}, true)`);
  try {
    await tx.execute(sql`
      UPDATE tenants
         SET settings = jsonb_set(
               settings,
               '{login_policy,two_factor,required_since}',
               to_jsonb(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
               true)
       WHERE id = ${tenantId}
         AND settings #>> '{login_policy,two_factor,enforcement}' = 'required'
         AND settings #> '{login_policy,two_factor,required_since}' IS NULL`);
    // Zero rows means another request stamped it (or an admin re-saved) in
    // between; read back whatever is stored now either way.
    const [row] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return row?.settings ?? settings;
  } finally {
    await tx.execute(sql`SELECT set_config('app.current_tenant', ${prevTenant}, true)`);
  }
}

/**
 * The 2FA policy status of this password sign-in.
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
export async function signInTwoFactorStatus(user: TwoFactorPolicyUser, tx?: RlsTransaction): Promise<TwoFactorPolicyStatus> {
  if (user.totpEnabled === true || user.isSuperAdmin === true) return NOT_APPLICABLE;
  const read = async (t: RlsTransaction) => {
    const [row] = await t.select({ tenantId: tenants.id, settings: tenants.settings })
      .from(tenantMembers)
      .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(and(eq(tenantMembers.userId, user.id), eq(tenantMembers.status, 'active')))
      .orderBy(
        desc(sql`(${tenantMembers.tenantId} = ${users.lastTenantId})::int`),
        asc(tenantMembers.createdAt),
      )
      .limit(1);
    if (!row) return undefined;
    return row.tenantId ? await stampTwoFactorRequiredSince(t, row.tenantId, row.settings) : row.settings;
  };
  const settings = tx ? await read(tx) : await withUserContext(user.id, read);
  return twoFactorPolicyStatus({ tenantSettings: settings, totpEnabled: user.totpEnabled, isSuperAdmin: user.isSuperAdmin });
}

/** Whether this password sign-in must get an enrollment-only session. */
export async function loginRequiresTwoFactorEnrollment(user: TwoFactorPolicyUser, tx?: RlsTransaction): Promise<boolean> {
  return (await signInTwoFactorStatus(user, tx)).enroll;
}

/**
 * The policy status of a signed-in user in the workspace requireAuth resolved
 * (`tenantId`, of which requireAuth proved an active membership). Stamps a
 * legacy policy's required_since the same way sign-in does. Used by
 * /api/tenant/me for the grace-period banner.
 */
export async function tenantTwoFactorStatus(tenantId: string, user: TwoFactorPolicyUser): Promise<TwoFactorPolicyStatus> {
  if (user.totpEnabled === true || user.isSuperAdmin === true) return NOT_APPLICABLE;
  const settings = await withTenantContext(tenantId, user.id, async (tx) => {
    const [row] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return row ? await stampTwoFactorRequiredSince(tx, tenantId, row.settings) : undefined;
  });
  return twoFactorPolicyStatus({ tenantSettings: settings, totpEnabled: user.totpEnabled, isSuperAdmin: user.isSuperAdmin });
}

/**
 * The 403 for a TOTP setup/enable request in a workspace whose policy is
 * 'off' ("users cannot enable 2FA"), or null to proceed. Super admins are
 * outside tenant policy, as at sign-in. Read in the workspace requireAuth
 * resolved (it proved the membership).
 */
export async function twoFactorEnableRefusal(ctx: { tenantId: string; userId: string; isSuperAdmin?: boolean }): Promise<NextResponse | null> {
  if (ctx.isSuperAdmin === true) return null;
  const settings = await withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
    const [row] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
    return row?.settings;
  });
  return twoFactorEnforcement(settings) === 'off' ? twoFactorDisabledByPolicyResponse() : null;
}
