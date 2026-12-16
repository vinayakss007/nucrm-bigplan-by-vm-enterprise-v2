/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { leads } from '@/drizzle/schema';
import { sql } from 'drizzle-orm';
import { ownerScope, ownerScopeSql, ownerCacheKey } from '@/lib/api/owner-scope';
import { withCache } from '@/lib/dashboard/widget-cache';
import { logError, tenantMeta } from '@/lib/errors-server';
import { withApiRoute, isPoolSaturationError } from '@/lib/api/with-api-route';

export const GET = withApiRoute(async (request: NextRequest) => {
  let ctx: Awaited<ReturnType<typeof requireAuth>> | undefined;
  try {
    ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const tid = ctx.tenantId;

    // `ctx` is a `let`, so the narrowing the guard above establishes does not
    // survive into the withCache closure (#2688).
    const auth = ctx;

    return withCache(tid, 'widget-leads', 300, async () => {
      // #2688 — the leads list narrows to the caller's own rows without
      // leads.view_all (app/api/tenant/leads/route.ts:90-92); these six counts did
      // not, and the entry was cached under the tenant alone.
      const mine = ownerScopeSql(ownerScope(auth, 'leads.view_all', leads));
      const result = await db.execute(sql`
        SELECT
          (SELECT COUNT(*)::int FROM ${leads} WHERE tenant_id = ${tid} AND deleted_at IS NULL${mine}) AS total,
          (SELECT COUNT(*)::int FROM ${leads} WHERE tenant_id = ${tid} AND deleted_at IS NULL${mine} AND lead_status = 'new') AS new,
          (SELECT COUNT(*)::int FROM ${leads} WHERE tenant_id = ${tid} AND deleted_at IS NULL${mine} AND lead_status = 'contacted') AS contacted,
          (SELECT COUNT(*)::int FROM ${leads} WHERE tenant_id = ${tid} AND deleted_at IS NULL${mine} AND lead_status = 'qualified') AS qualified,
          (SELECT COUNT(*)::int FROM ${leads} WHERE tenant_id = ${tid} AND deleted_at IS NULL${mine} AND lead_status = 'converted') AS converted,
          (SELECT COUNT(*)::int FROM ${leads} WHERE tenant_id = ${tid} AND deleted_at IS NULL${mine} AND created_at >= date_trunc('month', now())) AS new_this_month
      `);
      const row = result.rows?.[0] || {};
      return NextResponse.json({
        data: {
          total: Number(row['total'] ?? 0),
          new: Number(row['new'] ?? 0),
          contacted: Number(row['contacted'] ?? 0),
          qualified: Number(row['qualified'] ?? 0),
          converted: Number(row['converted'] ?? 0),
          newThisMonth: Number(row['new_this_month'] ?? 0),
        },
      });
    }, ownerCacheKey(auth, 'leads.view_all'));
  } catch (err) {
    if (isPoolSaturationError(err)) throw err;
    void logError({ error: err, context: 'GET /api/tenant/dashboard/widgets/leads', ...tenantMeta(ctx) });
    return NextResponse.json({ error: 'Widget failed' }, { status: 500 });
  }
});
