/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Module Auto-Install
 *
 * Automatically installs the correct set of modules for a tenant
 * based on their plan and/or industry template. The platform is designed
 * as a modular CRM backend that powers multiple small SaaS products -
 * each tenant/use-case only gets the modules relevant to them
 * (real estate, tech, agency, recruitment, etc.).
 *
 * Tenants can later selectively add more modules (lead scoring, WhatsApp,
 * email automation, campaigns) through the marketplace.
 */
import { eq, inArray } from 'drizzle-orm';
import { db } from '@/drizzle/db';
import { modules, tenantModules } from '@/drizzle/schema/modules';
import type { RlsTransaction } from '@/lib/db/rls';

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
import { BUILTIN_MODULES, ModuleRegistry } from '@/lib/modules/registry';
import { resolveTemplate } from '@/lib/templates/resolve';
import { logger } from '@/lib/logger';

/**
 * Plan-to-default-modules mapping.
 * Each plan tier gets a curated set of modules installed on signup.
 * Additional modules can be purchased/enabled individually.
 */
const PLAN_DEFAULT_MODULES: Record<string, string[]> = {
  free: ['core-crm', 'automation-basic'],
  essential: [
    'core-crm',
    'automation-basic',
    'sales-quotes',
    'email-sync',
    'forms-builder',
  ],
  starter: [
    'core-crm',
    'automation-basic',
    'automation-pro',
    'service-helpdesk',
    'sales-quotes',
    'marketing-segments',
    'whatsapp-bot',
    'email-sync',
  ],
  pro: [
    'core-crm',
    'automation-basic',
    'automation-pro',
    'service-helpdesk',
    'sales-quotes',
    'marketing-segments',
    'whatsapp-bot',
    'email-sync',
    'ai-assistant',
    'forms-builder',
    'calculated-fields',
    'analytics-pro',
  ],
  business: [
    'core-crm',
    'automation-basic',
    'automation-pro',
    'service-helpdesk',
    'sales-quotes',
    'marketing-segments',
    'whatsapp-bot',
    'email-sync',
    'ai-assistant',
    'forms-builder',
    'calculated-fields',
    'analytics-pro',
    'industry-templates',
  ],
  // Enterprise is the full catalogue, not a hand-list: anything added to
  // BUILTIN_MODULES is included by default, which is the promise the plan makes.
  enterprise: BUILTIN_MODULES.map(m => m.id),
};

/**
 * Get the default module IDs for a given plan.
 */
export function getDefaultModulesForPlan(planId: string): string[] {
  return PLAN_DEFAULT_MODULES[planId] ?? PLAN_DEFAULT_MODULES['free'] ?? [];
}

/**
 * Get the combined module list for a plan + optional industry template.
 * Template modules are merged with plan modules (union, no duplicates).
 * #2633: template modules come from product_templates (DB), so superadmin
 * edits to a template's module set actually take effect.
 */
export async function getModulesForPlanAndTemplate(planId: string, templateId?: string): Promise<string[]> {
  const planModules = getDefaultModulesForPlan(planId);

  if (!templateId) return planModules;

  const template = await resolveTemplate(templateId).catch(() => null);
  if (!template) return planModules;

  // Merge plan modules with template modules (deduplicated)
  const combined = new Set([...planModules, ...template.modules]);
  return Array.from(combined);
}

/**
 * Get the module IDs for a specific industry template.
 * Returns only modules that exist in BUILTIN_MODULES.
 */
export async function getTemplateModules(templateId: string): Promise<string[]> {
  const template = await resolveTemplate(templateId).catch(() => null);
  if (!template) return [];

  const validModuleIds = new Set(BUILTIN_MODULES.map(m => m.id));
  return template.modules.filter(id => validModuleIds.has(id));
}

/** A template module that a tenant-initiated install left out, and why. */
export interface SkippedTemplateModule {
  moduleId: string;
  reason: 'not_on_plan' | 'addon_not_purchased';
  message?: string;
}

/**
 * Install template-specific modules for a tenant.
 * This installs only the modules defined in the industry template,
 * skipping any that are already installed.
 *
 * `asTenant` (#5305): a tenant applying a template gets only what its plan allows. Modules the
 * plan does not offer (checkPlanGate) and paid add-ons it has not bought (checkAddonEntitlement)
 * are skipped and returned in `skipped`, not `failed`, so the caller can tell the tenant why.
 * The super-admin assign route omits it, because assigning a template is a grant.
 */
export async function installTemplateModules(
  tenantId: string,
  templateId: string,
  opts: { asTenant?: boolean } = {},
): Promise<{ installed: number; failed: string[]; skipped: SkippedTemplateModule[] }> {
  const moduleIds = await getTemplateModules(templateId);

  if (moduleIds.length === 0) return { installed: 0, failed: [], skipped: [] };

  let installed = 0;
  const failed: string[] = [];
  const skipped: SkippedTemplateModule[] = [];
  for (const moduleId of moduleIds) {
    try {
      const manifest = BUILTIN_MODULES.find(m => m.id === moduleId);
      if (!manifest) { failed.push(moduleId); continue; }
      if (opts.asTenant) {
        const plan = await ModuleRegistry.checkPlanGate(tenantId, moduleId);
        if (!plan.ok) { skipped.push({ moduleId, reason: 'not_on_plan', message: plan.error }); continue; }
        const paid = await db.transaction((tx) => ModuleRegistry.checkAddonEntitlement(tenantId, moduleId, tx));
        if (!paid.ok) { skipped.push({ moduleId, reason: 'addon_not_purchased', message: paid.error }); continue; }
      }

      // The `modules` registry is a global, super-admin-managed catalogue: its RLS INSERT
      // policy rejects tenant roles (even with ON CONFLICT DO NOTHING), which made every
      // template install fail silently and left blueprints without their modules. Tenants
      // may only READ the registry, so verify the row exists instead of inserting it.
      const [registered] = await db.select({ id: modules.id }).from(modules).where(eq(modules.id, moduleId)).limit(1);
      if (!registered) {
        logger.error('[auto-install] Module missing from the registry (seed the modules table)', { moduleId });
        failed.push(moduleId);
        continue;
      }
      // Install for tenant (skip if already installed)
      await db
        .insert(tenantModules)
        .values({
          tenantId,
          moduleId,
          status: 'active',
          enabledFeatures: [],
          settings: {},
        })
        .onConflictDoNothing();
      installed++;
    } catch (error) {
      logger.error('[auto-install] Failed to install template module', { moduleId, error: error instanceof Error ? error.message : String(error) });
      failed.push(moduleId);
    }
  }
  return { installed, failed, skipped };
}

/**
 * Install default modules for a tenant based on their plan.
 * Optionally accepts an industry template to merge additional modules.
 * This is called after tenant creation (signup or admin setup).
 * Skips modules that are already installed.
 */
export async function installDefaultModules(
  tenantId: string,
  planId: string,
  industryTemplate?: string,
  tx?: DbTransaction
): Promise<void> {
  // Bootstrap callers must pass their transaction. This writes `modules`
  // (registry INSERT gated on app.is_super_admin) and `tenant_modules`
  // (tenant_isolation); neither GUC exists on a fresh pooled connection, so
  // running it on `db` installed nothing while the catch below logged the
  // failure as non-fatal.
  const client = tx ?? db;
  const moduleIds = await getModulesForPlanAndTemplate(planId, industryTemplate);

  if (moduleIds.length === 0) return;

  try {
    for (const moduleId of moduleIds) {
      const manifest = BUILTIN_MODULES.find(m => m.id === moduleId);
      if (!manifest) continue;

      // Ensure module exists in registry table
      await client
        .insert(modules)
        .values({
          id: moduleId,
          name: manifest.name,
          version: manifest.version,
          description: manifest.description ?? null,
          category: manifest.category ?? null,
          icon: manifest.icon ?? null,
          manifest: manifest,
        })
        .onConflictDoNothing();

      // Install for tenant (skip if already installed)
      await client
        .insert(tenantModules)
        .values({
          tenantId,
          moduleId,
          status: 'active',
          enabledFeatures: [],
          settings: {},
        })
        .onConflictDoNothing();
    }
  } catch (error) {
    logger.error('[auto-install] Failed to install default modules', { error: error instanceof Error ? error.message : String(error) });
    // Non-fatal: tenant can still use the platform, modules can be installed later
  }
}

/**
 * Install a plan's default modules after a plan change, on the caller's tenant-bound transaction.
 *
 * Signup runs installDefaultModules; a plan change through the billing webhooks did not run
 * anything, so an upgrade from starter to pro left the tenant without pro's modules. This variant
 * differs from installDefaultModules in two ways the webhook context needs: it never writes the
 * global `modules` registry (its INSERT policy is super-admin only, and the webhook context is a
 * tenant one), and it does not swallow errors, because a caught error inside a Postgres
 * transaction leaves it aborted. Callers that must not fail wrap it in a savepoint.
 *
 * Additive and idempotent: ON CONFLICT DO NOTHING keeps existing rows (including disabled ones)
 * as they are, and nothing is removed, so a downgrade keeps every installed module.
 * Returns the number of default modules found in the registry.
 */
export async function installPlanDefaultModules(
  planTx: RlsTransaction,
  tenantId: string,
  planId: string,
): Promise<number> {
  const wanted = getDefaultModulesForPlan(planId);
  if (wanted.length === 0) return 0;

  const registered = await planTx.select({ id: modules.id }).from(modules).where(inArray(modules.id, wanted));
  const ids = registered.map(r => r.id);
  const missing = wanted.filter(id => !ids.includes(id));
  if (missing.length > 0) {
    logger.error('[auto-install] Plan default modules missing from the registry (seed the modules table)', { planId, missing });
  }
  if (ids.length === 0) return 0;

  await planTx
    .insert(tenantModules)
    .values(ids.map(moduleId => ({ tenantId, moduleId, status: 'active', enabledFeatures: [], settings: {} })))
    .onConflictDoNothing();
  return ids.length;
}
