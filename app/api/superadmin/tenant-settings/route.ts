/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Super-Admin: Per-tenant Settings drill-in
 *   GET   /api/superadmin/tenant-settings?tenant_id=...
 *   PATCH /api/superadmin/tenant-settings  { tenant_id, settings: { ... } }
 *
 * Read + write summary of every settings sub-tree for a single tenant.
 * PATCH merges provided keys into the existing settings JSON column.
 *
 * `localization.currency` here is the workspace currency, which lives in
 * `settings.default_currency` (#5402), the one key invoices and quotes read.
 * GET reports the effective value from workspaceCurrencyFromSettings(); PATCH
 * writes a supplied currency to `default_currency` and does not store it inside
 * `localization`, where nothing prices in it.
 */
import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { tenantSettingsPatchBodySchema } from '@/lib/api/schemas/api-a-1';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { tenants, tenantMembers } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { logSuperAdminAction } from '@/lib/audit/super-admin';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { normalizeCurrencyCode, workspaceCurrencyFromSettings } from '@/lib/currency';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });

    const { searchParams } = new URL(req.url);
    const tenantId = searchParams.get('tenant_id');
    if (!tenantId) return NextResponse.json(apiFail('BAD_REQUEST', 'tenant_id required'), { status: 400 });

    const [tenant] = await db
      .select({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        status: tenants.status,
        planId: tenants.planId,
        currentUsers: tenants.currentUsers,
        currentContacts: tenants.currentContacts,
        currentDeals: tenants.currentDeals,
        settings: tenants.settings,
        createdAt: tenants.createdAt,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) return NextResponse.json(apiFail('NOT_FOUND', 'Tenant not found'), { status: 404 });

    const settings = (tenant.settings as Record<string, unknown>) ?? {};
    const memberCount = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.status, 'active')));

    return NextResponse.json({
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
        plan_id: tenant.planId,
        current_users: tenant.currentUsers,
        current_contacts: tenant.currentContacts,
        current_deals: tenant.currentDeals,
        active_members: memberCount[0]?.c ?? 0,
        created_at: tenant.createdAt,
      },
      // Surface every settings sub-tree the tenant admin can edit
      settings: {
        localization:  localizationWithCurrency(settings),
        login_policy:  settings['login_policy'] ?? null,
        picklists:     settings['picklists'] ?? null,
        user_defaults: settings['user_defaults'] ?? null,
        // Other arbitrary keys (anything tenants drop into settings)
        other_keys: Object.keys(settings).filter(k => !['localization','login_policy','picklists','user_defaults'].includes(k)),
      },
    });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });

    const parsed = validateBody(tenantSettingsPatchBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;
    const { tenant_id, settings: incoming } = body;

    const [tenant] = await db
      .select({ id: tenants.id, name: tenants.name, settings: tenants.settings })
      .from(tenants)
      .where(eq(tenants.id, tenant_id))
      .limit(1);

    if (!tenant) return NextResponse.json(apiFail('NOT_FOUND', 'Tenant not found'), { status: 404 });

    const guardResult = await concurrencyGuard(db, tenants, tenant_id, tenant_id, body.expectedUpdatedAt);
    if (guardResult) return guardResult;

    const existing = (tenant.settings as Record<string, unknown>) ?? {};
    // #5402: a currency sent inside localization is the workspace currency.
    let currency: string | null = null;
    const loc = incoming.localization;
    if (loc && typeof loc === 'object' && 'currency' in loc) {
      const { currency: raw, ...rest } = loc as Record<string, unknown>;
      if (raw !== undefined && raw !== null && raw !== '') {
        currency = normalizeCurrencyCode(raw);
        if (!currency) return NextResponse.json(apiFail('BAD_REQUEST', `Unsupported currency: ${String(raw).slice(0, 16)}`), { status: 400 });
      }
      incoming.localization = rest;
    }
    // Merge only the known editable keys
    const allowedKeys = ['localization', 'login_policy', 'picklists', 'user_defaults'] as const;
    const merged = { ...existing };
    const changedKeys: string[] = [];
    for (const key of allowedKeys) {
      if (key in incoming) {
        changedKeys.push(key);
        if (incoming[key] === null) {
          delete merged[key];
        } else {
          merged[key] = incoming[key];
        }
      }
    }

    if (currency) {
      merged['default_currency'] = currency;
      changedKeys.push('default_currency');
    }

    const [updated] = await db
      .update(tenants)
      .set({ settings: merged })
      .where(eq(tenants.id, tenant_id))
      .returning();

    if (!updated) return NextResponse.json(apiFail('NOT_FOUND', 'Tenant not found'), { status: 404 });

    // Audit-log the settings mutation the same way sibling super-admin routes do
    // (fire-and-forget; logSuperAdminAction swallows its own errors so a logging
    // failure never breaks the update response). Record only WHICH top-level
    // settings sub-trees changed — never the values, which may hold secrets.
    await logSuperAdminAction({
      adminId: ctx.userId,
      adminEmail: ctx.user?.email || '',
      action: 'tenant.settings_changed',
      targetType: 'tenant',
      targetId: tenant_id,
      targetName: tenant.name,
      tenantId: tenant_id,
      tenantName: tenant.name,
      metadata: { changes: changedKeys },
    });

    return NextResponse.json({ ok: true, message: 'Settings updated' });
 
 
  } catch (err) {
    return apiError(err);
  }
});

/**
 * The stored localization sub-tree with `currency` set to the effective
 * workspace currency. Null (platform defaults) only when neither a
 * localization override nor a workspace currency is stored.
 */
function localizationWithCurrency(settings: Record<string, unknown>): Record<string, unknown> | null {
  const loc = settings['localization'];
  const stored = loc && typeof loc === 'object' ? (loc as Record<string, unknown>) : null;
  if (!stored && settings['default_currency'] == null && settings['currency'] == null) return null;
  return { ...(stored ?? {}), currency: workspaceCurrencyFromSettings(settings) };
}
