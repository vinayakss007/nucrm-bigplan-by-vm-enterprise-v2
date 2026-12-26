/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { escapeLike } from '@/lib/api/sanitize-like';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { customEntities } from '@/drizzle/schema';
import { eq, and, isNull, ilike, desc } from 'drizzle-orm';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { apiError } from '@/lib/api-error';
import { z } from 'zod';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';

const createEntitySchema = z.object({
  slug: z.string().min(1).max(100).regex(/^[a-z0-9_-]+$/),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  icon: z.string().max(50).optional(),
  fields: z.array(z.object({
    name: z.string().min(1).max(100),
    type: z.enum(['text', 'number', 'boolean', 'date', 'email', 'url', 'phone', 'select', 'json']),
    required: z.boolean().optional().default(false),
    label: z.string().max(200).optional(),
    options: z.array(z.string()).optional(),
  })).optional().default([]),
  settings: z.record(z.string(), z.unknown()).default({}),
  isActive: z.boolean().optional().default(true),
});

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const url = new URL(request.url);
    const search = url.searchParams.get('search') || '';
    const { limit, offset } = parseLimitOffset(url.searchParams, { defaultLimit: 50, maxLimit: 100 });

    const conditions = [
      eq(customEntities.tenantId, ctx.tenantId),
      isNull(customEntities.deletedAt),
    ];

    if (search) {
      conditions.push(ilike(customEntities.name, `%${escapeLike(search)}%`));
    }

    const rows = await db
      .select()
      .from(customEntities)
      .where(and(...conditions))
      .orderBy(desc(customEntities.createdAt))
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

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'customFields', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // #3294: defining an entity type is workspace-wide schema config, so it takes the
    // gate the custom-field DEFINITION routes already require (#3001). Reading the
    // model and writing a record stay member-open.
    const permErr = requirePerm(ctx, 'settings.manage');
    if (permErr) return permErr;

    const rawBody = await readJsonBody(request);
    const validated = validateBody(createEntitySchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const [row] = await db.insert(customEntities).values({
      tenantId: ctx.tenantId,
      slug: v.slug,
      name: v.name,
      description: v.description,
      icon: v.icon,
      fields: v.fields,
      settings: v.settings,
      isActive: v.isActive,
    }).returning();

    const { tenantId: _tenantId, ...safeRow } = (row ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeRow }, { status: 201 });
  } catch (err: unknown) {
    return apiError(err);
  }
});
