/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createServiceSchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { services } from '@/drizzle/schema';
import { eq, and, desc, like, isNull, type SQL} from 'drizzle-orm';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiError } from '@/lib/api-error';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — role gate on the catalog/document surface, checked before any DB work.
    const denied = requirePerm(ctx, 'services.view');
    if (denied) return denied;
    const { tenantId, userId: _userId, isSuperAdmin, noWorkspace } = ctx;

    // Superadmin without tenant needs to use a real tenant
    if (isSuperAdmin && (noWorkspace || !tenantId)) {
      return NextResponse.json({ 
        error: 'Superadmin must select a tenant workspace',
        code: 'SUPERADMIN_NO_TENANT'
      }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const category = searchParams.get('category');
    const search = searchParams.get('search');
    const activeOnly = searchParams.get('active') !== 'false';

 
 
    // DELETE is a soft delete (deletedAt), so the list/picker must exclude the
    // tombstone or a deleted service keeps surfacing (#2236).
    const conditions: SQL[] = [eq(services.tenantId, tenantId), isNull(services.deletedAt)];
    if (activeOnly) conditions.push(eq(services.isActive, true));
    if (category) conditions.push(eq(services.category, category));
    if (search) conditions.push(like(services.name, `%${search}%`));

    const fullRows = await db.select().from(services).where(and(...conditions)).orderBy(desc(services.createdAt));
    // #5061: full-row read; the tenant key never leaves the API.
    const results = fullRows.map((row) => {
      const { tenantId: _tenantId, ...safe } = row as typeof row & { tenantId?: string };
      return safe;
    });
    // `data` is the standard envelope used by the other entity endpoints
    // (#655 MG-03); `services` is kept for existing consumers. Additive, so no
    // caller breaks.
    return NextResponse.json({ data: results, services: results });
 
 
  } catch (error) {
    // M1: `detail: error.message` sent drizzle's `Failed query: <SQL>` to the
    // client. apiError logs the detail and answers a fixed message.
    void logError({ error, context: 'tenant/services GET' });
    return apiError(error, 'Failed to fetch services');
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'services', 'post');
    if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — role gate on the catalog/document surface, checked before any DB work.
    const denied = requirePerm(ctx, 'services.manage');
    if (denied) return denied;
    const { tenantId, userId } = ctx;

    const rawBody = await readJsonBody(request);
    const validated = validateBody(createServiceSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const { name, description, category, hourly_rate: hourlyRate, monthly_rate: monthlyPrice, yearly_rate: yearlyPrice, is_active: _isActive } = v;

    if (!name) {
      return NextResponse.json({ error: 'Service name is required' }, { status: 400 });
    }

    const [service] = await db.insert(services).values({
      tenantId,
      contactId: null,
      companyId: null,
      name,
      description,
      category,
      pricingType: 'fixed',
      unitPrice: null,
      hourlyRate: hourlyRate ? String(hourlyRate) : null,
      monthlyPrice: monthlyPrice ? String(monthlyPrice) : null,
      yearlyPrice: yearlyPrice ? String(yearlyPrice) : null,
      taxRate: '0',
      taxable: true,
      currency: 'USD',
      durationMinutes: null,
      durationHours: null,
      imageUrl: null,
      tags: [],
      createdBy: userId,
    }).returning();

    const { tenantId: _tenantId, ...safeService } = (service ?? {}) as Record<string, unknown>;
    return NextResponse.json({ service: safeService }, { status: 201 });
  } catch (error) {
    void logError({ error, context: 'tenant/services POST' });
    return NextResponse.json({ error: 'Failed to create service' }, { status: 500 });
  }
});