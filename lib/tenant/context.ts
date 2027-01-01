/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getCurrentUserForToken } from '@/lib/auth/session';
import { db } from '@/drizzle/db';
import { tenants, users, plans, tenantMembers, roles } from '@/drizzle/schema';
import { eq, and, or, sql, desc } from 'drizzle-orm';
import { setTenantContext, withUserContext } from '@/lib/db/rls';
import { withPinnedConnection } from '@/lib/db/request-connection';
import type { TenantContext, TenantStatus, TenantSettings } from '@/types';
import { isTrialLapsed } from '@/lib/auth/tenant-access';
import { WORKSPACE_UNAVAILABLE_PATH, workspaceLock } from '@/lib/tenant/workspace-lock';
import { TWO_FACTOR_SETUP_PATH, twoFactorPolicyStatus } from '@/lib/auth/two-factor-enrollment';

/**
 * #1615: pin ONE PoolClient for the whole server-component context resolution
 * so setTenantContext() (session GUC) and the tenant/membership lookups here run
 * on the SAME connection. No-op under PgBouncer. Note: Server Component data
 * queries that run in the page AFTER requireTenantCtx() returns are outside this
 * ALS scope — see lib/db/request-connection.ts header and DEPLOYMENT.md for the
 * documented scope boundary.
 */
export async function requireTenantCtx(): Promise<TenantContext> {
  return withPinnedConnection(() => requireTenantCtxInner());
}

async function requireTenantCtxInner(): Promise<TenantContext> {
  const cookieStore = await cookies();
  const token = cookieStore.get('nucrm_session')?.value;
  
  // If no token, use demo fallback only in dev mode — NEVER in production
  if (!token) {
    if (process.env['NODE_ENV'] === 'production' || process.env['ALLOW_DEMO_MODE'] !== 'true') {
      redirect('/auth/login');
    }
    // Try to get or create default demo tenant
    const demoTenant = await db.query.tenants.findFirst({
      where: or(eq(tenants.slug, 'demo'), eq(tenants.name, 'Demo Workspace'))
    });
    
    if (demoTenant) {
      // Get or create demo user
      const demoUser = await db.query.users.findFirst({
        where: eq(users.email, 'demo@nucrm.local')
      });
      
      const userId = demoUser?.id || 'demo-user';
      const plan = await db.query.plans.findFirst({
        where: eq(plans.id, demoTenant.planId || 'free')
      });

      await setTenantContext(demoTenant.id, userId);
      
      return {
        userId,
        tenantId: demoTenant.id,
        roleSlug: 'admin',
        permissions: { all: true },
        isAdmin: true,
        isSuperAdmin: false,
        tenant: {
          id: demoTenant.id,
          status: (demoTenant.status as TenantStatus) || 'active',
          trial_ends_at: demoTenant.trialEndsAt?.toISOString() ?? null,
          name: demoTenant.name || 'Demo Workspace',
          plan_id: demoTenant.planId || 'free',
          primary_color: demoTenant.primaryColor || '#7c3aed',
          settings: (demoTenant.settings as TenantSettings) || {} as TenantSettings,
          current_users: demoTenant.currentUsers || 1,
          current_contacts: demoTenant.currentContacts || 0,
          current_deals: demoTenant.currentDeals || 0,
        },
        plan: {
          id: plan?.id || 'free',
          name: plan?.name || 'Free',
          max_users: plan?.maxUsers || 5,
          max_contacts: plan?.maxContacts || 500,
          max_deals: plan?.maxDeals || 100,
          max_automations: plan?.maxAutomations || 3,
          features: (plan?.features as string[]) || [],
        },
      };
    }
    
    // No demo tenant - redirect to setup
    redirect('/setup');
  }

  // #2216: verifyToken alone kept serving revoked/logged-out JWTs for the
  // full 30-day lifetime — getCurrentUserForToken also requires a live
  // sessions row.
  const payload = await getCurrentUserForToken(token);
  if (!payload) redirect('/auth/login');

  // PP-026: turning a cookie into an identity is a PRE-AUTH READ, but every
  // policy on users / tenant_members / tenants keys off app.current_user —
  // a value this very lookup is supposed to establish. With no context set the
  // fail-closed RLS policies matched zero rows, so `row` was always undefined
  // and every freshly signed-up (and every logged-in) user was bounced to
  // /auth/no-workspace, i.e. the "Set Up Your Workspace / Workspace Name *"
  // page, despite already owning a tenant.
  //
  // Run the lookup scoped to the verified token's user id. setUserContext only
  // admits self-scoped reads (own memberships + the roles of tenants you belong
  // to); app.current_tenant stays empty, so no other tenant's rows are
  // reachable from here.
  const row = await withUserContext(payload.id, (tx) => tx
    .select({
      user_id: users.id,
      is_super_admin: users.isSuperAdmin,
      totp_enabled: users.totpEnabled,
      tenant_id: tenantMembers.tenantId,
      role_slug: tenantMembers.roleSlug,
      permissions: roles.permissions,
      tenant_name: tenants.name,
      plan_id: tenants.planId,
      primary_color: tenants.primaryColor,
      tenant_settings: tenants.settings,
      tenant_status: tenants.status,
      trial_ends_at: tenants.trialEndsAt,
      tenant_deleted_at: tenants.deletedAt,
      current_users: tenants.currentUsers,
      current_contacts: tenants.currentContacts,
      current_deals: tenants.currentDeals,
      plan_name: plans.name,
      max_users: plans.maxUsers,
      max_contacts: plans.maxContacts,
      max_deals: plans.maxDeals,
      max_automations: plans.maxAutomations,
      features: plans.features,
    })
    .from(users)
    .innerJoin(tenantMembers, and(eq(tenantMembers.userId, users.id), eq(tenantMembers.status, 'active')))
    .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
    .leftJoin(plans, eq(plans.id, tenants.planId))
    .leftJoin(roles, eq(roles.id, tenantMembers.roleId))
    .where(eq(users.id, payload.id))
    .orderBy(desc(sql`${tenantMembers.tenantId} = ${users.lastTenantId}`), tenantMembers.createdAt)
    .limit(1)
    .then((res) => res[0]));

  if (!row) {
    // Same chicken-and-egg: the super-admin probe also needs the proven-user
    // context to see its own row. Without it a first-run super admin would be
    // sent to /auth/no-workspace instead of /superadmin/dashboard.
    const user = await withUserContext(payload.id, (tx) => tx
      .select({ isSuperAdmin: users.isSuperAdmin })
      .from(users)
      .where(eq(users.id, payload.id))
      .limit(1)
      .then((res) => res[0]));
    if (user?.isSuperAdmin) redirect('/superadmin/dashboard');
    redirect('/auth/no-workspace');
  }

  // Set RLS context for Server Component queries
  await setTenantContext(row.tenant_id, row.user_id);

  const perms: Record<string, boolean> = (row.permissions as Record<string, boolean>) ?? {};
  const isAdmin = row.role_slug === 'admin' || row.is_super_admin === true;

  // A suspended, cancelled or soft-deleted workspace: requireAuth refuses its
  // APIs with TENANT_INACTIVE (lib/auth/tenant-access.ts), so rendering its
  // pages only showed a broken app. Send the user to the page that explains it
  // and offers another workspace or sign-out. Super admins are outside tenant
  // state, as in requireAuth.
  if (row.is_super_admin !== true) {
    const lock = workspaceLock({ status: row.tenant_status, deletedAt: row.tenant_deleted_at, trialEndsAt: row.trial_ends_at });
    if (lock === 'suspended' || lock === 'closed') redirect(WORKSPACE_UNAVAILABLE_PATH);
  }

  // Audit 2026-12-30 finding 9: past the "2FA required" deadline a user without
  // TOTP only reaches the setup page; requireAuth refuses the APIs the same way.
  if (twoFactorPolicyStatus({ tenantSettings: row.tenant_settings, totpEnabled: row.totp_enabled, isSuperAdmin: row.is_super_admin }).enroll) {
    redirect(TWO_FACTOR_SETUP_PATH);
  }

  // The same rule requireAuth applies to the API (lib/auth/tenant-access.ts).
  if (isTrialLapsed(row.tenant_status, row.trial_ends_at)) {
    const { headers } = await import('next/headers');
    try {
      const headersList = await headers();
      // x-pathname is set by proxy.ts; the old Next headers are kept as a
      // fallback but no longer exist in Next 16, which made every path look
      // non-exempt and sent even /tenant/trial-expired back to itself.
      const pathname = headersList.get('x-pathname')
        ?? headersList.get('x-invoke-path')
        ?? headersList.get('next-url')
        ?? '';
      const isExempt = pathname.startsWith('/tenant/settings') || pathname.startsWith('/tenant/trial-expired') || pathname.startsWith('/api/');
      if (!isExempt) redirect('/tenant/trial-expired');
    } catch {
      // Fallback to default on corrupted storage data
      redirect('/tenant/trial-expired');
    }
  }

  return {
    userId: row.user_id,
    tenantId: row.tenant_id,
    roleSlug: row.role_slug,
    permissions: perms,
    isAdmin,
    isSuperAdmin: row.is_super_admin ?? false,
    tenant: {
      id: row.tenant_id,
      status: (row.tenant_status as TenantStatus),
      trial_ends_at: row.trial_ends_at?.toISOString() ?? null,
      name: row.tenant_name,
      plan_id: row.plan_id || 'free',
      primary_color: row.primary_color ?? '#7c3aed',
      settings: (row.tenant_settings as TenantSettings) ?? {} as TenantSettings,
      current_users: row.current_users ?? 0,
      current_contacts: row.current_contacts ?? 0,
      current_deals: row.current_deals ?? 0,
    },
    plan: {
      id: row.plan_id || 'free',
      name: row.plan_name || 'Free',
      max_users: row.max_users || 5,
      max_contacts: row.max_contacts || 1000,
      max_deals: row.max_deals || 500,
      max_automations: row.max_automations || 5,
      features: (row.features as string[]) ?? [],
    },
  };
}

/** Check a permission given a TenantContext */
export function can(ctx: TenantContext, perm: string): boolean {
  if (ctx.isSuperAdmin || ctx.isAdmin) return true;
  return ctx.permissions['all'] === true || ctx.permissions[perm] === true;
}

/** Whether the tenant is at or over a resource limit */
export function isAtLimit(ctx: TenantContext, resource: 'contacts' | 'users' | 'deals'): boolean {
  if (ctx.plan.id === 'enterprise') return false;
  const limits: Record<'contacts' | 'users' | 'deals', number> = {
    contacts: ctx.plan.max_contacts,
    users: ctx.plan.max_users,
    deals: ctx.plan.max_deals,
  };
  const current: Record<'contacts' | 'users' | 'deals', number> = {
    contacts: ctx.tenant.current_contacts,
    users: ctx.tenant.current_users,
    deals: ctx.tenant.current_deals ?? 0,
  };
  const limit = limits[resource];
  if (!limit || limit < 0) return false;
  return (current[resource] ?? 0) >= limit;
}
