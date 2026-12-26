/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { requireModule } from '@/lib/modules/gate';
import { db } from '@/drizzle/db';
import { territories } from '@/drizzle/schema/territories';
import { eq, and } from 'drizzle-orm';
import { getTerritoryTree } from '@/lib/territories';
import { z } from 'zod';
import { uuidIdSchema, uuidIdSchemaWith } from '@/lib/validation/uuid';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { concurrencyGuard, checkStaleUpdate } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { stripTenantId } from '@/lib/api/strip-tenant-id';

const createTerritorySchema = z.object({
  name: z.string().min(1, 'name is required'),
  type: z.enum(['country', 'state', 'city', 'region', 'custom']).or(z.string().min(1)),
  parentId: uuidIdSchema.optional().nullable(),
  geoConfig: z.record(z.string(), z.unknown()).optional().default({}),
});

const updateTerritorySchema = z.object({
  id: uuidIdSchemaWith('id is required'),
  name: z.string().optional(),
  type: z.enum(['country', 'state', 'city', 'region', 'custom']).or(z.string()).optional(),
  parentId: uuidIdSchema.optional().nullable(),
  geoConfig: z.record(z.string(), z.unknown()).optional(),
  assignedTo: uuidIdSchema.optional(),
  expectedUpdatedAt: z.coerce.date().optional(),
});

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const gate = await requireModule(ctx.tenantId, 'core-crm', ctx.isSuperAdmin);
    if (gate) return gate;

    const tree = await getTerritoryTree(ctx.tenantId);
    return NextResponse.json({ data: tree });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const gate = await requireModule(ctx.tenantId, 'core-crm', ctx.isSuperAdmin);
    if (gate) return gate;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;

    const raw = await readJsonBody(req);
    const parsed = validateBody(createTerritorySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { name, type, parentId, geoConfig } = parsed.data;

    const [row] = await db.insert(territories).values({
      tenantId: ctx.tenantId,
      name,
      type: type as typeof territories.$inferInsert.type,
      parentId: parentId || null,
      geoConfig: geoConfig || {},
    }).returning();

    return NextResponse.json({ data: stripTenantId(row) }, { status: 201 });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const PUT = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const gate = await requireModule(ctx.tenantId, 'core-crm', ctx.isSuperAdmin);
    if (gate) return gate;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;

    const raw = await readJsonBody(req);
    const parsed = validateBody(updateTerritorySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { id, name, type, parentId, geoConfig, assignedTo } = parsed.data;

    if (parentId !== undefined && parentId !== null) {
      if (parentId === id) return NextResponse.json(apiFail('BAD_REQUEST', 'A territory cannot be its own parent'), { status: 400 });
      // Walk up from the proposed parent; hitting id means parentId is inside this node's subtree.
      let current: string | null = parentId;
      const seen = new Set<string>();
      while (current) {
        if (current === id) return NextResponse.json(apiFail('BAD_REQUEST', 'A territory cannot be moved under its own descendant'), { status: 400 });
        if (seen.has(current)) break;
        seen.add(current);
        const [parent] = await db.select({ parentId: territories.parentId }).from(territories).where(and(eq(territories.id, current), eq(territories.tenantId, ctx.tenantId))).limit(1);
        current = (parent?.parentId as string | null | undefined) ?? null;
      }
    }

    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (name !== undefined) updates['name'] = name;
    if (type !== undefined) updates['type'] = type;
    if (parentId !== undefined) updates['parentId'] = parentId;
    if (geoConfig !== undefined) updates['geoConfig'] = geoConfig;
    if (assignedTo !== undefined) updates['assignedTo'] = assignedTo;

    // A territory may not become its own descendant: the tree builder treats
    // every node in a cycle as non-root, so the whole subtree disappears from
    // the page and can no longer be edited.
    if (parentId) {
      let cursor: string | null = parentId;
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor)) {
        if (cursor === id) {
          return NextResponse.json(apiFail('BAD_REQUEST', 'A territory cannot be nested under itself or one of its own children'), { status: 400 });
        }
        seen.add(cursor);
        const [parent] = await db
          .select({ parentId: territories.parentId })
          .from(territories)
          .where(and(eq(territories.id, cursor), eq(territories.tenantId, ctx.tenantId)))
          .limit(1);
        cursor = parent?.parentId ?? null;
      }
    }

    const concurrencyWhere = concurrencyGuard(territories, parsed.data.expectedUpdatedAt);
    const whereConditions = [eq(territories.id, id), eq(territories.tenantId, ctx.tenantId)];
    if (concurrencyWhere) whereConditions.push(concurrencyWhere);

    const [row] = await db
      .update(territories)
      .set(updates)
      .where(and(...whereConditions))
      .returning();

    const stale = checkStaleUpdate(row);
    if (stale) return stale;

    return NextResponse.json({ data: stripTenantId(row) });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'territories', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const gate = await requireModule(ctx.tenantId, 'core-crm', ctx.isSuperAdmin);
    if (gate) return gate;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'id query param is required' }, { status: 400 });
    }

    // Soft delete
    // #3212: `territories` spreads `utils.lifecycle()`, not `utils.audit()`, so it
    // has no `deleted_by` column. Drizzle renders a set key the table does not
    // declare as nothing, so `deletedBy: ctx.userId` was silently dropped and the
    // tombstone recorded no deleter. The `as Record<string, unknown>` cast is what
    // hid this from tsc; it goes too, so the compiler now enforces the column list.
    const [row] = await db
      .update(territories)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(territories.id, id), eq(territories.tenantId, ctx.tenantId)))
      .returning();

    if (!row) {
      return NextResponse.json({ error: 'Territory not found' }, { status: 404 });
    }

    return NextResponse.json({ data: { id, deleted: true } });
 
 
  } catch (err) {
    return apiError(err);
  }
});
