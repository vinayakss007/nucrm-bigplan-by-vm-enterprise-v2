/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createRoleSchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { roles } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantId } from '@/lib/api/strip-tenant-id';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'team.view');
    if (deny) return deny;

    const data = await db.select({
      id: roles.id,
      name: roles.name,
      slug: roles.slug,
      description: roles.description,
      permissions: roles.permissions,
      createdAt: roles.createdAt,
    })
    .from(roles)
    .where(and(eq(roles.tenantId, ctx.tenantId), isNull(roles.deletedAt)))
    .orderBy(roles.name);

    return NextResponse.json({ data });
 
 
  } catch (err) {
    await logError({ error: err, context: 'roles GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'roles', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'team.manage_roles');
    if (deny) return deny;

    const body = await readJsonBody(request);
    const validated = validateBody(createRoleSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const slug = v.name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');

    const slugTaken = await db.select({ id: roles.id }).from(roles)
      .where(and(eq(roles.tenantId, ctx.tenantId), eq(roles.slug, slug), isNull(roles.deletedAt)))
      .limit(1);
    if (slugTaken.length > 0) {
      return NextResponse.json({ error: 'A role with this name already exists' }, { status: 409 });
    }

    const [newRole] = await db.insert(roles)
      .values({
        tenantId: ctx.tenantId,
        name: v.name,
        slug,
        description: v.description || null,
        permissions: v.permissions || {},
      })
      .returning();

    return NextResponse.json({ data: stripTenantId(newRole) }, { status: 201 });
 
 
  } catch (err) {
    // Race against the pre-check above: two parallel creates with the same
    // slug — the unique index wins; surface it as 409, not a 500.
    const pg = err as { code?: string; cause?: { code?: string } };
    if ((pg.cause?.code ?? pg.code) === '23505') {
      return NextResponse.json({ error: 'A role with this name already exists' }, { status: 409 });
    }
    await logError({ error: err, context: 'roles POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
