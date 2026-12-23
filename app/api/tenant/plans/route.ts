/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { plans } from '@/drizzle/schema';
import { eq, asc } from 'drizzle-orm';
import { dbCache } from '@/lib/db/cache';
import { withApiRoute } from '@/lib/api/with-api-route';

/**
 * GET /api/tenant/plans
 * Public read-only plans endpoint for tenant billing page.
 * Uses cache to reduce DB load.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const rows = await dbCache('plans:all', 10 * 60 * 1000, () =>
      db.query.plans.findMany({
        limit: 200,
        where: eq(plans.isActive, true),
        orderBy: [asc(plans.sortOrder)],
      })
    );

    // Drizzle rows are camelCase; the billing/settings screens read snake_case.
    // Ship both rather than letting one contract quietly read undefined.
    const data = rows.map((p) => ({
      ...p,
      price_monthly: Number(p.priceMonthly ?? 0),
      price_yearly: Number(p.priceYearly ?? 0),
      max_contacts: p.maxContacts,
      max_users: p.maxUsers,
      max_deals: p.maxDeals,
      max_automations: p.maxAutomations,
      max_forms: p.maxForms,
      max_api_calls_day: p.maxApiCallsDay,
      max_storage_gb: Number(p.maxStorageGb ?? 0),
      sort_order: p.sortOrder,
    }));

    return NextResponse.json({ data });
 
 
  } catch (err) {
    return apiError(err);
  }
});
