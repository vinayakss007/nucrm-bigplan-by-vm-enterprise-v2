/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { requireTenantCtx } from '@/lib/tenant/context';
import { db } from '@/drizzle/db';
import { users } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';
import TenantShell from '@/components/tenant/layout/shell';
import type { ProfileInfo } from '@/components/tenant/layout/types';
import BrandingProvider from '@/components/branding/branding-provider';
import PlanFeatureScript from '@/components/tenant/layout/plan-feature-script';
import AnnouncementBanner from '@/components/tenant/announcement-banner';
import { tenantToBranding } from '@/lib/branding';
import { withTenantScope } from '@/lib/api/with-api-route';
import { ModuleProvider, type ModuleInfo } from '@/lib/modules/client-gate';
import { ModuleRegistry } from '@/lib/modules/registry';
import { isEnabled, AB_UI_FLAG_KEYS } from '@/lib/flags';
import { AbFlagsProvider } from '@/components/shared/ab-flags-provider';
import { logError } from '@/lib/errors-server';
import { WorkspaceCurrencyProvider } from '@/hooks/use-workspace-currency';
import { workspaceCurrencyFromSettings } from '@/lib/currency';

export const dynamic = 'force-dynamic';

export default async function TenantLayout({ children }: { children: React.ReactNode }) {
  return withTenantScope(async () => {
  const ctx = await requireTenantCtx();

  // Load the tenant's modules on the server, in parallel with the profile
  // read, and hand them to ModuleProvider as initialModules. Without this the
  // provider was never mounted anywhere, useModules() fell back to a default
  // context whose hasModule() is always false, and the sidebar permanently
  // hid every module-gated item (AI, Quotes, Helpdesk, Forms, Workflows...).
  // Server-loading also removes the client /api/tenant/modules round-trip
  // that made those items pop in (or never appear) after first paint.
  // On failure fall back to undefined so the provider fetches client-side.
  const modulesPromise = ModuleRegistry.getTenantModules(ctx.tenantId)
    .then((installed): ModuleInfo[] => ModuleRegistry.getAll().map(m => {
      const inst = installed.find(i => i.module_id === m.id);
      return {
        id: m.id,
        name: m.name,
        status: (inst?.status ?? 'available') as ModuleInfo['status'],
        category: m.category,
        icon: m.icon,
        features: m.features ?? [],
        enabledFeatures: (inst?.enabledFeatures as string[] | undefined) ?? [],
      };
    }))
    .catch((error) => {
      void logError({ error, context: 'tenant layout: initial modules load failed' });
      return undefined;
    });

  const [[user], initialModules] = await Promise.all([
    db.select({
      id: users.id,
      email: users.email,
      fullName: users.fullName,
      avatarUrl: users.avatarUrl,
      emailVerified: users.emailVerified,
      metadata: users.metadata,
    })
    .from(users)
    .where(eq(users.id, ctx.userId))
    .limit(1),
    modulesPromise,
  ]);

  const tenant = { ...ctx.tenant, plan: ctx.plan };
  const branding = tenantToBranding(ctx.tenant);

  // A/B experiments (#4994): resolve only the A/B flags for this tenant and
  // user. Anything not explicitly true renders the current UI (A).
  const abFlags = Object.fromEntries(
    await Promise.all(
      AB_UI_FLAG_KEYS.map(async (key) =>
        [key, await isEnabled(key, { tenantId: ctx.tenantId, userId: ctx.userId })] as const
      )
    )
  );

  // Profile object mapped for compatibility with legacy components.
  // Shape matches ProfileInfo (which allows extra fields via its index signature).
  const profile: ProfileInfo = {
    id: user?.id,
    email: user?.email,
    full_name: user?.fullName,
    avatar_url: user?.avatarUrl,
    email_verified: user?.emailVerified,
    is_super_admin: ctx.isSuperAdmin,
    // users.metadata is an untyped jsonb column (unknown); narrow it to the
    // documented prefs shape ProfileInfo expects. Consumers (sidebar) still
    // guard with Array.isArray before reading hidden_nav_items.
    metadata: user?.metadata as ProfileInfo['metadata'],
  };

  const planFeatures = JSON.stringify(ctx.plan.features ?? []);
  const isSuperAdmin = ctx.isSuperAdmin;

  return (
    <AbFlagsProvider flags={abFlags}>
    <BrandingProvider branding={branding}>
      <PlanFeatureScript planFeatures={planFeatures} isSuperAdmin={isSuperAdmin} />
      <ModuleProvider initialModules={initialModules}>
      <WorkspaceCurrencyProvider currency={workspaceCurrencyFromSettings(ctx.tenant.settings)}>
      <TenantShell
        tenant={tenant} 
        profile={profile} 
        roleSlug={ctx.roleSlug}
        permissions={ctx.permissions} 
        isAdmin={ctx.isAdmin} 
        isSuperAdmin={ctx.isSuperAdmin}
        emailVerified={user?.emailVerified ?? true} 
        email={user?.email ?? ''}
      >
        <AnnouncementBanner />
        {children}
      </TenantShell>
      </WorkspaceCurrencyProvider>
      </ModuleProvider>
    </BrandingProvider>
    </AbFlagsProvider>
  );

  });
}
