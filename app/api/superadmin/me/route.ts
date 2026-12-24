/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { tenants, contacts } from '@/drizzle/schema';
import { eq, sql } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { apiFail } from '@/lib/api/api-envelope';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    // Super admin's own org (the one they created when they signed up)
    const [ownTenant] = await db
      .select({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        status: tenants.status,
        planId: tenants.planId,
      })
      .from(tenants)
      .where(eq(tenants.ownerId, ctx.userId))
      .orderBy(tenants.createdAt)
      .limit(1);

    // Currently selected tenant (could be an impersonated one)
    let currentTenant = null;
    if (ctx.tenantId) {
      const contactCountSubquery = db
        .select({
          tenantId: contacts.tenantId,
          count: sql<number>`count(*)::int`.as('contacts_count'),
        })
        .from(contacts)
        .where(sql`${contacts.deletedAt} IS NULL`)
        .groupBy(contacts.tenantId)
        .as('cc');

      const [tenant] = await db
        .select({
          id: tenants.id,
          name: tenants.name,
          slug: tenants.slug,
          status: tenants.status,
          planId: tenants.planId,
          contactsCount: sql<number>`COALESCE(${contactCountSubquery.count}, 0)`,
        })
        .from(tenants)
        .leftJoin(contactCountSubquery, eq(contactCountSubquery.tenantId, tenants.id))
        .where(eq(tenants.id, ctx.tenantId))
        .limit(1);
      
      currentTenant = tenant || null;
    }

    // #1093 — standardize on the AGENTS.md `{ data, meta?, error? }` envelope.
    // The payload is nested under `data`; the flat keys are kept alongside for
    // backward compatibility with any consumer not yet migrated (mirrors the
    // superset strategy used for the other superadmin routes in #1675).
    const payload = {
      userId: ctx.userId,
      // Own org — protected from suspension/deletion in UI
      ownTenantId: ownTenant?.id || null,
      ownTenantName: ownTenant?.name || null,
      // Currently active tenant context
      currentTenantId: currentTenant?.id || null,
      currentTenantName: currentTenant?.name || null,
      currentTenant,
      isImpersonating: currentTenant?.id !== ownTenant?.id && !!currentTenant,
    };
    return NextResponse.json({
      // Spell the nested keys out: guard:contract-shape resolves nested reads
      // (`data.currentTenantId`) against literal response shapes (#3773).
      data: {
        userId: payload.userId,
        ownTenantId: payload.ownTenantId,
        ownTenantName: payload.ownTenantName,
        currentTenantId: payload.currentTenantId,
        currentTenantName: payload.currentTenantName,
        currentTenant: payload.currentTenant,
        isImpersonating: payload.isImpersonating,
      },
      ok: true,
      ...payload,
    });
 
 
  } catch (err) {
    await logError({ error: err, context: 'superadmin/me GET', requestMethod: 'GET' });
    return apiError(err);
  }
});
