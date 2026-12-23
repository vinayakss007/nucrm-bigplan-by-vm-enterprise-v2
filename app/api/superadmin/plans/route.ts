/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createPlanSchema, updatePlanSchema } from '@/lib/api/schemas';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { plans, tenants } from '@/drizzle/schema';
import { eq, and, sql, asc } from 'drizzle-orm';
import { logSuperAdminAction } from '@/lib/audit/super-admin';
import { concurrencyGuard, concurrencyGuardById } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { apiFail } from '@/lib/api/api-envelope';

// Postgres driver errors carry a SQLSTATE `code` alongside Error.message.
function isUniqueViolation(err: unknown): boolean {
  return ((err as { code?: string }).code === '23505'
    || (err instanceof Error && err.message.includes('unique constraint')));
}

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });
    
    const rows = await db
      .select()
      .from(plans)
      .orderBy(asc(plans.sortOrder));

    // The console form (and the PATCH body) speak snake_case; the Drizzle
    // row is camelCase. Without these aliases the form seeded every field
    // with its `|| 0` default and the next save wrote those zeros back.
    const data = rows.map((p) => ({
      ...p,
      price_monthly: Number(p.priceMonthly ?? 0),
      price_yearly: Number(p.priceYearly ?? 0),
      max_users: p.maxUsers,
      max_contacts: p.maxContacts,
      max_deals: p.maxDeals,
      max_storage_gb: Number(p.maxStorageGb ?? 0),
      max_automations: p.maxAutomations,
      max_forms: p.maxForms,
      max_api_calls_day: p.maxApiCallsDay,
      sort_order: p.sortOrder,
    }));

    return NextResponse.json({ data });
 
  } catch (err) {
    await logError({ error: err, context: 'superadmin/plans GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });
    
    const rawBody = await readJsonBody(request);
    const validated = validateBody(createPlanSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const slug = (v.id || v.slug || v.name || 'plan').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');

    const [row] = await db
      .insert(plans)
      .values({
        id: v.id || sql`gen_random_uuid()`,
        name: v.name || slug,
        slug,
        priceMonthly: (v.price_monthly ?? 0).toString(),
        priceYearly: (v.price_yearly ?? 0).toString(),
        maxUsers: v.max_users ?? 5,
        maxContacts: v.max_contacts ?? 1000,
        maxDeals: v.max_deals ?? 500,
        maxStorageGb: (v.max_storage_gb ?? 1).toString(),
        maxAutomations: v.max_automations ?? 5,
        maxForms: v.max_forms ?? 3,
        maxApiCallsDay: v.max_api_calls_day ?? 1000,
        features: v.features ?? [],
        sortOrder: v.sort_order ?? 99,
        isActive: true,
        description: v.description || null,
        priceCents: (v.price_monthly ?? 0) * 100,
        price: (v.price_monthly ?? 0).toString(),
      })
      .returning();

    if (!row) {
      await logError({ error: new Error('Plan insert returned no row'), context: 'superadmin/plans POST' });
      return NextResponse.json(apiFail('PLAN_CREATE_FAILED', 'Failed to create plan'), { status: 500 });
    }

    const auditLogged = await logSuperAdminAction({
      adminId: ctx.userId,
      adminEmail: ctx.user?.email || "",
      action: 'subscription.plan_changed',
      targetType: 'plan',
      targetId: row.id,
      targetName: v.name || slug,
      metadata: { slug, price_monthly: v.price_monthly },
    });
    if (!auditLogged) {
      await db.delete(plans).where(eq(plans.id, row.id));
      await logError({ error: new Error('Plan creation rolled back: audit log insert failed'), context: 'superadmin/plans POST' });
      return NextResponse.json(apiFail('AUDIT_WRITE_FAILED', 'Plan creation rolled back because the audit log could not be written'), { status: 500 });
    }

    return NextResponse.json({ data: row }, { status: 201 });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return NextResponse.json(apiFail('CONFLICT', 'A plan with this identifier already exists'), { status: 409 });
    }
    await logError({ error: err, context: 'superadmin/plans POST', requestMethod: 'POST' });
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });
    
    const rawBody = await readJsonBody(request);
    const validated = validateBody(updatePlanSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const { id } = v;
    if (!id) return NextResponse.json(apiFail('BAD_REQUEST', 'Plan ID required'), { status: 400 });

    const expectedUpdatedAt = rawBody.expectedUpdatedAt ?? rawBody._updated_at;

    const guardResponse = await concurrencyGuardById(db, plans, id, expectedUpdatedAt);
    if (guardResponse) return guardResponse;

    const updateData: Partial<typeof plans.$inferInsert> = { updatedAt: new Date() };
    // updatePlanSchema is createPlanSchema.partial(), and Zod keeps the inner
    // DEFAULT on an optional field: parsing { id } still yields price_monthly: 0,
    // max_users: 5, features: [] … So "!== undefined" wrote every default over the
    // stored plan. Only keys the caller actually sent are written.
    const given = (key: string) => Object.prototype.hasOwnProperty.call(rawBody, key);

    if (given('name') && v.name !== undefined) {
      updateData.name = v.name;
      updateData.slug = v.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    }
    if (given('price_monthly') && v.price_monthly !== undefined) {
      updateData.priceMonthly = v.price_monthly.toString();
      updateData.price = v.price_monthly.toString();
      updateData.priceCents = Math.round(v.price_monthly * 100);
    }
    if (given('price_yearly') && v.price_yearly !== undefined) {
      updateData.priceYearly = v.price_yearly.toString();
    }
    if (given('max_users') && v.max_users !== undefined) updateData.maxUsers = v.max_users;
    if (given('max_contacts') && v.max_contacts !== undefined) updateData.maxContacts = v.max_contacts;
    if (given('max_deals') && v.max_deals !== undefined) updateData.maxDeals = v.max_deals;
    if (given('max_storage_gb') && v.max_storage_gb !== undefined) updateData.maxStorageGb = v.max_storage_gb.toString();
    if (given('max_automations') && v.max_automations !== undefined) updateData.maxAutomations = v.max_automations;
    if (given('max_forms') && v.max_forms !== undefined) updateData.maxForms = v.max_forms;
    if (given('max_api_calls_day') && v.max_api_calls_day !== undefined) updateData.maxApiCallsDay = v.max_api_calls_day;
    if (given('features') && v.features !== undefined) updateData.features = v.features;
    if (given('sort_order') && v.sort_order !== undefined) updateData.sortOrder = v.sort_order;
    if (rawBody.is_active !== undefined) updateData.isActive = rawBody.is_active;
    if (given('description') && v.description !== undefined) updateData.description = v.description;

    const updatedAtGuard = concurrencyGuard(plans, expectedUpdatedAt);

    const [row] = await db
      .update(plans)
      .set(updateData)
      .where(and(eq(plans.id, id), ...(updatedAtGuard ? [updatedAtGuard] : [])))
      .returning();

    if (!row) return NextResponse.json(apiFail('CONFLICT', 'Plan was modified by another user — please refresh'), { status: 409 });

    await logSuperAdminAction({
      adminId: ctx.userId,
      adminEmail: ctx.user?.email || "",
      action: 'subscription.plan_changed',
      targetType: 'plan',
      targetId: id,
      targetName: row.name,
      metadata: { changes: Object.keys(updateData).filter(k => k !== 'updatedAt') },
    });

    return NextResponse.json({ data: row });
 
  } catch (err) {
    if (isUniqueViolation(err)) {
      return NextResponse.json(apiFail('CONFLICT', 'A plan with this name already exists'), { status: 409 });
    }
    await logError({ error: err, context: 'superadmin/plans PATCH', requestMethod: 'PATCH' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });
    
    const { id } = await readJsonBody(request);
    if (!id) return NextResponse.json(apiFail('BAD_REQUEST', 'Plan ID required'), { status: 400 });

    // Check if any tenants use this plan
    const [usage] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(tenants)
      .where(eq(tenants.planId, id));

    if (usage && usage.count > 0) {
      return NextResponse.json(apiFail('BAD_REQUEST', `Cannot delete plan — ${usage.count} tenant(s) are using it`), { status: 400 });
    }

    await db.delete(plans).where(eq(plans.id, id));

    await logSuperAdminAction({
      adminId: ctx.userId,
      adminEmail: ctx.user?.email || "",
      action: 'subscription.plan_changed',
      targetType: 'plan',
      targetId: id,
    });

    return NextResponse.json({ ok: true });
 
  } catch (err) {
    await logError({ error: err, context: 'superadmin/plans DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});

