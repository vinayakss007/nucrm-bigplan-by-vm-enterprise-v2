/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { withTenantDb } from '@/lib/db';
import { contacts, deals, leads } from '@/drizzle/schema';
import { sql } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { rateLimitRead } from '@/lib/api/read-rate-limit';
import { logError } from '@/lib/errors-server';

/**
 * GET /api/tenant/analytics/stats
 *
 * #4300 — this endpoint used to answer literal zeros for every tenant. It
 * authenticated the caller, checked the permission, and then returned
 * `{ totalContacts: 0, totalLeads: 0, totalDeals: 0 }` without touching the
 * database, so a workspace with 55 contacts looked empty to any consumer of
 * this route while `/analytics/usage` and `/dashboard/stats` reported the real
 * counts. Stubs are not allowed on production paths (AGENTS.md rule 4).
 *
 * The response shape is unchanged; only the source of the numbers is. One
 * statement keeps the pinned connection (#1615) to a single round trip, and
 * every count filters `deleted_at IS NULL` so a soft-deleted row is not
 * reported as live inventory.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitRead(request, 'analytics');
    if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'reports.view');
    if (deny) return deny;

    // #3405: bind tenant context explicitly at the DB choke point rather than
    // relying solely on ambient state on a pooled connection. withTenantDb
    // opens a transaction and SET LOCALs app.current_tenant/app.current_user
    // before this read; RLS then denies any cross-tenant row, and the explicit
    // tenantId predicate is defense in depth.
    const counts = await withTenantDb(ctx.tenantId, ctx.userId, async (db) => {
      const result = await db.execute<{
        totalContacts: number;
        totalLeads: number;
        totalDeals: number;
      }>(sql`
        SELECT
          (SELECT count(*)::int FROM ${contacts}
            WHERE ${contacts.tenantId} = ${ctx.tenantId}
              AND ${contacts.deletedAt} IS NULL) AS "totalContacts",
          (SELECT count(*)::int FROM ${leads}
            WHERE ${leads.tenantId} = ${ctx.tenantId}
              AND ${leads.deletedAt} IS NULL) AS "totalLeads",
          (SELECT count(*)::int FROM ${deals}
            WHERE ${deals.tenantId} = ${ctx.tenantId}
              AND ${deals.deletedAt} IS NULL) AS "totalDeals"
      `);
      return result.rows[0];
    });

    return NextResponse.json({
      data: {
        totalContacts: Number(counts?.totalContacts ?? 0),
        totalLeads: Number(counts?.totalLeads ?? 0),
        totalDeals: Number(counts?.totalDeals ?? 0),
      },
    });
  } catch (err) {
    void logError({ error: err, context: 'analytics/stats GET' });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
});
