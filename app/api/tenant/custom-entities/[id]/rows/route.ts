/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { validateBody } from '@/lib/api/validate';
import { z } from 'zod';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { customEntities, customEntityData } from '@/drizzle/schema';
import { eq, and, isNull, desc, sql } from 'drizzle-orm';
import { readJsonBody } from '@/lib/api/validate';
import { apiError } from '@/lib/api-error';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';

export const GET = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const entityId = (await params).id;
    const url = new URL(request.url);
    const search = url.searchParams.get('search') || '';
    const { limit, offset } = parseLimitOffset(url.searchParams, { defaultLimit: 50, maxLimit: 100 });

    const conditions = [
      eq(customEntityData.tenantId, ctx.tenantId),
      eq(customEntityData.entityId, entityId),
      isNull(customEntityData.deletedAt),
    ];

    if (search) {
      const safeSearch = search.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
      conditions.push(sql`cast(${customEntityData.data} as text) ILIKE ${'%' + safeSearch + '%'} ESCAPE '\\'`);
    }

    const rows = await db
      .select()
      .from(customEntityData)
      .where(and(...conditions))
      .orderBy(desc(customEntityData.createdAt))
      .limit(limit)
      .offset(offset);

    // #5061: strip the tenant key from the full-row list response.
    const safeRows = rows.map((row) => {
      const { tenantId: _tenantId, ...safe } = row as typeof row & { tenantId?: string };
      return safe;
    });
    return NextResponse.json({ data: safeRows });
  } catch (err: unknown) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const limited = await rateLimitMutating(request, 'customFields', 'post');
    if (limited) return limited;
    const denied = requirePerm(ctx, 'settings.manage');
    if (denied) return denied;

    const entityId = (await params).id;

    const [entity] = await db
      .select()
      .from(customEntities)
      .where(and(eq(customEntities.id, entityId), eq(customEntities.tenantId, ctx.tenantId), isNull(customEntities.deletedAt)))
      .limit(1);

    if (!entity) return NextResponse.json({ error: 'Entity type not found' }, { status: 404 });

    const rawBody = await readJsonBody(request);
    const dataSchema = (entity.fields as Array<{ name: string; type: string; required?: boolean; label?: string }>) || [];

    if (!rawBody || typeof rawBody !== 'object' || Object.keys(rawBody).length === 0) {
      return NextResponse.json({ error: 'Request body must contain data fields' }, { status: 400 });
    }

    const shape: Record<string, z.ZodTypeAny> = Object.fromEntries(
      dataSchema.map((field) => [field.name, z.any().optional()])
    );
    const parsed = validateBody(z.object(shape), rawBody);
    if (parsed instanceof NextResponse) return parsed;
    const cleanData = parsed.data;

    const errors: string[] = [];
    for (const field of dataSchema) {
      const value = cleanData[field.name];
      if (field.required && (value === undefined || value === null || value === '')) {
        errors.push(`Field "${field.label || field.name}" is required`);
        continue;
      }
      if (value !== undefined && value !== null && value !== '') {
        switch (field.type) {
          case 'number':
            if (isNaN(Number(value))) errors.push(`Field "${field.label || field.name}" must be a number`);
            break;
          case 'boolean':
            if (typeof value !== 'boolean' && value !== 'true' && value !== 'false') {
              errors.push(`Field "${field.label || field.name}" must be a boolean`);
            }
            break;
          case 'email':
            if (typeof value === 'string' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
              errors.push(`Field "${field.label || field.name}" must be a valid email`);
            }
            break;
        }
      }
    }

    if (errors.length > 0) {
      return NextResponse.json({ error: 'Validation failed', details: errors }, { status: 400 });
    }

    const [row] = await db.insert(customEntityData).values({
      tenantId: ctx.tenantId,
      entityId,
      data: cleanData,
    }).returning();

    const { tenantId: _tenantId, ...safeRow } = (row ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeRow }, { status: 201 });
  } catch (err: unknown) {
    return apiError(err);
  }
});
