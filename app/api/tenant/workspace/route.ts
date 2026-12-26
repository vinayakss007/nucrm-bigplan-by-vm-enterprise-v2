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
import { and, eq, sql } from 'drizzle-orm';
import { dbCache, invalidateCache } from '@/lib/db/cache';
import { checkRateLimit } from '@/lib/rate-limit';
import { readJsonBody } from '@/lib/api/validate';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';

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

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const limited = await checkRateLimit(request, { action: 'settings_update', max: 30, windowMinutes: 1 });
    if (limited) return limited;

    const body = await readJsonBody(request);
    const expectedUpdatedAt = body.expectedUpdatedAt ?? body._updated_at;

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
      const [current] = await db
        .select({ settings: tenants.settings })
        .from(tenants)
        .where(eq(tenants.id, ctx.tenantId))
        .limit(1);
      const existingSettings = (current?.settings as Record<string, unknown> | null) ?? {};
      updateData.settings = { ...existingSettings, ...(body.settings as Record<string, unknown>) };
    }
    if (body.logo_url !== undefined) updateData.logoUrl = body.logo_url;
    if (body.favicon_url !== undefined) updateData.faviconUrl = body.favicon_url;
    if (body.subdomain !== undefined) updateData.subdomain = body.subdomain;
    if (body.custom_domain !== undefined) updateData.customDomain = body.custom_domain;

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ error: 'No valid fields' }, { status: 400 });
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
    return apiError(err);
  }
});
