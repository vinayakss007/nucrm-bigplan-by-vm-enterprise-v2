/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { setTenantContext } from '@/lib/db/rls';
import { tenants, users, plans, subscriptions, roles, tenantMembers } from '@/drizzle/schema';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { dbCache, invalidateCache } from '@/lib/db/cache';
import { checkRateLimit } from '@/lib/rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { apiFail } from '@/lib/api/api-envelope';
import { brandingUrlProblem, customDomainProblem, subdomainProblem, tenantHostConflict } from '@/lib/security/workspace-domains';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { normalizeCurrencyCode } from '@/lib/currency';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const tenant = await dbCache(`workspace:${ctx.tenantId}`, 2*60*1000, async () => {
      const [row] = await db.select({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        ownerId: tenants.ownerId,
        planId: tenants.planId,
        // Snake aliases: the settings pages were written against these names.
        plan_id: tenants.planId,
        status: tenants.status,
        logoUrl: tenants.logoUrl,
        faviconUrl: tenants.faviconUrl,
        primaryColor: tenants.primaryColor,
        industry: tenants.industry,
        companySize: tenants.companySize,
        country: tenants.country,
        settings: tenants.settings,
        subdomain: tenants.subdomain,
        customDomain: tenants.customDomain,
        createdAt: tenants.createdAt,
        updatedAt: tenants.updatedAt,
        // #4843: the Organization overview reads these; without them it
        // rendered blank names, "Free" prices and zero usage over a real tenant.
        trial_ends_at: tenants.trialEndsAt,
        current_contacts: tenants.currentContacts,
        current_users: tenants.currentUsers,
        current_deals: tenants.currentDeals,
        plan_name: plans.name,
        price_monthly: plans.priceMonthly,
        price_yearly: plans.priceYearly,
        max_users: plans.maxUsers,
        max_contacts: plans.maxContacts,
        max_deals: plans.maxDeals,
        max_automations: plans.maxAutomations,
        features: plans.features,
        // Surface the Stripe customer ID so the billing UI can decide
        // whether to show "Manage Billing" / "Invoices" buttons.
        stripe_customer_id: subscriptions.stripeCustomerId,
      })
      .from(tenants)
      .leftJoin(plans, eq(plans.id, tenants.planId))
      .leftJoin(subscriptions, eq(subscriptions.tenantId, tenants.id))
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1);
      return row;
    });

    return NextResponse.json({ data: tenant });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { name } = await readJsonBody(request);
    if (!name?.trim()) return NextResponse.json({ error: 'name required' }, { status: 400 });

    const slug = name.toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'') + '-' + Date.now().toString(36);
    
    const tenant = await db.transaction(async (tx) => {
      const [t] = await tx.insert(tenants).values({
        name: name.trim(),
        slug,
        ownerId: ctx.userId,
        planId: 'free',
        status: 'trialing',
      }).returning({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        status: tenants.status,
        planId: tenants.planId,
        createdAt: tenants.createdAt,
      });

      if (!t) throw new Error('Failed to create workspace');

      // Without an owner membership + admin role the new workspace is
      // unreachable: requireAuth resolves the request's role through
      // tenant_members, so the creator would loop back to the workspace
      // setup screen forever. Mirror the bootstrap in create-admin, scoped
      // to this same transaction (a nested transaction could not see the
      // not-yet-committed tenant row).
      await setTenantContext(t.id, ctx.userId, tx);
      const [adminRole] = await tx.insert(roles).values({
        tenantId: t.id,
        slug: 'admin',
        name: 'Administrator',
        permissions: { all: true },
        isSystem: true,
      }).onConflictDoUpdate({
        target: [roles.tenantId, roles.slug],
        targetWhere: sql`${roles.deletedAt} IS NULL`,
        set: { permissions: { all: true }, updatedAt: new Date() },
      }).returning({ id: roles.id });
      if (!adminRole) throw new Error('Failed to create workspace admin role');
      await tx.insert(tenantMembers).values({
        tenantId: t.id,
        userId: ctx.userId,
        roleSlug: 'admin',
        roleId: adminRole.id,
        status: 'active',
        joinedAt: new Date(),
      }).onConflictDoUpdate({
        target: [tenantMembers.tenantId, tenantMembers.userId],
        targetWhere: sql`${tenantMembers.deletedAt} IS NULL`,
        set: { status: 'active', roleSlug: 'admin', roleId: adminRole.id, updatedAt: new Date() },
      });

      await tx.update(users)
        .set({ lastTenantId: t.id })
        .where(eq(users.id, ctx.userId));

      return t;
    });

    // Return a minimal safe shape (no internal tenant columns / tenantId leak beyond the workspace id).
    const safe = tenant ? {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      status: tenant.status,
      planId: tenant.planId,
      createdAt: tenant.createdAt,
    } : null;
    return NextResponse.json({ data: safe }, { status: 201 });
 
 
  } catch (err) {
    return apiError(err);
  }
});

/**
 * H3 (API audit): the settings keys this route may write. Everything else in
 * `tenants.settings` has an owner route with its own validation and
 * permission check (login_policy → tenant/admin/login-policy, ai_providers →
 * tenant/admin/ai-providers, limitOverrides → superadmin limits, allowedOrigins
 * read by lib/api/gateway.ts, picklists, localization, user_defaults, ...).
 * Unknown keys are refused with 400 rather than dropped, so a caller learns
 * that the write did not happen.
 */
const currencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter ISO code')
  .refine((c) => normalizeCurrencyCode(c) !== null, 'Unsupported currency');

const workspaceSettingsSchema = z
  .object({
    timezone: z
      .string()
      .max(64)
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, 'Unknown time zone'),
    // #5402: the workspace currency is settings.default_currency (read by
    // workspaceCurrencyFromSettings). `currency` is the pre-#5402 name; it is
    // still accepted and stored as default_currency.
    default_currency: currencyCode,
    currency: currencyCode,
    autoInvoiceOnWon: z.boolean(),
  })
  .partial()
  .strict();

/** '' and null both clear an optional text column. */
const clearable = (max: number) => z.string().trim().max(max).nullable().optional();

const updateWorkspaceSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(200).optional(),
  primary_color: z
    .string()
    .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'Colour must be a hex value like #7c3aed')
    .nullable()
    .optional(),
  industry: clearable(100),
  company_size: clearable(50),
  country: clearable(100),
  settings: workspaceSettingsSchema.nullable().optional(),
  logo_url: clearable(2048),
  favicon_url: clearable(2048),
  subdomain: clearable(63).transform((v) => (v ? v.toLowerCase() : v)),
  custom_domain: clearable(253).transform((v) => (v ? v.toLowerCase().replace(/\.$/, '') : v)),
  expectedUpdatedAt: z.string().optional(),
  _updated_at: z.string().optional(),
});

const invalid = (field: string, message: string) =>
  NextResponse.json(apiFail('VALIDATION_ERROR', message, [{ field, message }]), { status: 400 });
const subdomainTaken = () => NextResponse.json(apiFail('CONFLICT', 'Subdomain is already taken'), { status: 409 });
const customDomainTaken = () =>
  NextResponse.json(apiFail('CONFLICT', 'Domain is already used by another workspace'), { status: 409 });

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const limited = await checkRateLimit(request, { action: 'settings_update', max: 30, windowMinutes: 1 });
    if (limited) return limited;

    const parsed = validateBody(updateWorkspaceSchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;
    const expectedUpdatedAt = body.expectedUpdatedAt ?? body._updated_at;

    const [current] = await db
      .select({
        settings: tenants.settings,
        subdomain: tenants.subdomain,
        customDomain: tenants.customDomain,
        logoUrl: tenants.logoUrl,
        faviconUrl: tenants.faviconUrl,
      })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1);

    // Format checks run only on a changed value, so a workspace that already
    // holds a value from before these rules can still save its other fields.
    const subdomain = body.subdomain === undefined ? undefined : body.subdomain || null;
    if (subdomain && subdomain !== current?.subdomain) {
      const problem = subdomainProblem(subdomain);
      if (problem) return invalid('subdomain', problem);
      // tenants_read_all (0054) lets this see every workspace. This read gives
      // the friendly answer; uq_tenants_subdomain_lower_live (0164, #5306)
      // refuses a racing duplicate and the catch below maps it to this 409.
      const [taken] = await db
        .select({ id: tenants.id })
        .from(tenants)
        .where(and(sql`lower(${tenants.subdomain}) = ${subdomain}`, ne(tenants.id, ctx.tenantId), isNull(tenants.deletedAt)))
        .limit(1);
      if (taken) return subdomainTaken();
    }

    const customDomain = body.custom_domain === undefined ? undefined : body.custom_domain || null;
    if (customDomain && customDomain !== current?.customDomain) {
      const problem = customDomainProblem(customDomain);
      if (problem) return invalid('custom_domain', problem);
      // uq_tenants_custom_domain_lower_live (0164) refuses a racing duplicate; the catch maps it to this 409.
      const [taken] = await db
        .select({ id: tenants.id })
        .from(tenants)
        .where(and(sql`lower(${tenants.customDomain}) = ${customDomain}`, ne(tenants.id, ctx.tenantId), isNull(tenants.deletedAt)))
        .limit(1);
      if (taken) return customDomainTaken();
    }

    for (const [field, value, stored] of [
      ['logo_url', body.logo_url, current?.logoUrl],
      ['favicon_url', body.favicon_url, current?.faviconUrl],
    ] as const) {
      if (value && value !== stored) {
        const problem = brandingUrlProblem(value, ctx.tenantId);
        if (problem) return invalid(field, problem);
      }
    }

    const updateData: Partial<typeof tenants.$inferInsert> = {};

    // Map allowed fields to camelCase
    if (body.name !== undefined) updateData.name = body.name;
    if (body.primary_color !== undefined) updateData.primaryColor = body.primary_color;
    if (body.industry !== undefined) updateData.industry = body.industry;
    if (body.company_size !== undefined) updateData.companySize = body.company_size;
    if (body.country !== undefined) updateData.country = body.country;
    // Merge `settings` (shallow) into the existing jsonb rather than replacing
    // it wholesale, so a partial payload (e.g. only { autoInvoiceOnWon }) can
    // never clobber other keys like timezone/currency.
    if (body.settings !== undefined && body.settings !== null) {
      const existingSettings = (current?.settings as Record<string, unknown> | null) ?? {};
      const { currency: legacyCurrency, ...incoming } = body.settings;
      const merged: Record<string, unknown> = { ...existingSettings, ...incoming };
      // #5402: one stored workspace currency. A legacy `currency` lands in
      // default_currency. The old top-level key is dropped only when a currency
      // is written, since until then it is the read fallback.
      const nextCurrency = incoming.default_currency ?? legacyCurrency;
      if (nextCurrency !== undefined) {
        merged['default_currency'] = nextCurrency;
        delete merged['currency'];
      }
      updateData.settings = merged;
    }
    if (body.logo_url !== undefined) updateData.logoUrl = body.logo_url || null;
    if (body.favicon_url !== undefined) updateData.faviconUrl = body.favicon_url || null;
    if (subdomain !== undefined) updateData.subdomain = subdomain;
    if (customDomain !== undefined) updateData.customDomain = customDomain;

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json(apiFail('VALIDATION_ERROR', 'No valid fields'), { status: 400 });
    }

    updateData.updatedAt = new Date();

    const updatedAtGuard = concurrencyGuard(tenants, expectedUpdatedAt);

    const [tenant] = await db.update(tenants)
      .set(updateData)
      .where(and(eq(tenants.id, ctx.tenantId), ...(updatedAtGuard ? [updatedAtGuard] : [])))
      .returning({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        ownerId: tenants.ownerId,
        planId: tenants.planId,
        plan_id: tenants.planId,
        status: tenants.status,
        logoUrl: tenants.logoUrl,
        faviconUrl: tenants.faviconUrl,
        primaryColor: tenants.primaryColor,
        industry: tenants.industry,
        companySize: tenants.companySize,
        country: tenants.country,
        settings: tenants.settings,
        subdomain: tenants.subdomain,
        customDomain: tenants.customDomain,
        createdAt: tenants.createdAt,
        updatedAt: tenants.updatedAt,
      });

    if (!tenant) return NextResponse.json({ error: 'Conflicts with another update' }, { status: 409 });

    invalidateCache(`workspace:${ctx.tenantId}`);

    return NextResponse.json({ data: tenant });
 
 
  } catch (err) {
    // #5306: lost the race the read check above cannot close.
    const host = tenantHostConflict(err);
    if (host === 'subdomain') return subdomainTaken();
    if (host === 'custom_domain') return customDomainTaken();
    return apiError(err);
  }
});
