/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiFail } from '@/lib/api/api-envelope';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { deadLetterQueue } from '@/drizzle/schema/automation';
import { eq, and, desc, sql } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { deadLetterActionBodySchema } from '@/lib/api/schemas/api-b-2';
import { stripTenantIdMany } from '@/lib/api/strip-tenant-id';
import { concurrencyGuardById } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { parseLimitOffset } from '@/lib/api/query-params';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // finder4 #7: webhook target URLs are credentials (catch-hook URLs carry
    // tokens), and deliveries and dead letters carry payloads. Reads are admin-only,
    // like every write here.
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });

    const filters = [eq(deadLetterQueue.tenantId, ctx.tenantId)];
    if (status) filters.push(eq(deadLetterQueue.status, status));

    const [items, countResult] = await Promise.all([
      db
        .select()
        .from(deadLetterQueue)
        .where(and(...filters))
        .orderBy(desc(deadLetterQueue.createdAt))
        .limit(limit)
        .offset(offset),
      db
        // int8 comes back from node-postgres as a STRING (no setTypeParser in
        // this repo), so `pagination.total` used to be "3" instead of 3. The
        // `::int` cast is the convention the other list routes use; keep it.
        .select({ count: sql<number>`count(*)::int` })
        .from(deadLetterQueue)
        .where(and(...filters)),
    ]);

    return NextResponse.json({
      // #5061: full rows; the tenant key never leaves the API.
      data: stripTenantIdMany(items),
      pagination: {
        total: countResult[0]?.count || 0,
        limit,
        offset,
      },
    });
 
 
  } catch (err) {
    await logError({ error: err, context: 'dead-letter GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
  const limited = await rateLimitMutating(request, 'workflows', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;

    const parsed = validateBody(deadLetterActionBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { id, action, resolution, expectedUpdatedAt } = parsed.data;

    const conflict = await concurrencyGuardById(db, deadLetterQueue, id, expectedUpdatedAt);
    if (conflict) return conflict;

    // #3407: `retry` and `resolve` both write `status`, but concurrencyGuardById
    // is a no-op unless the caller supplied expectedUpdatedAt. Read the
    // from-state and pin it in each UPDATE's WHERE so a concurrent resolution
    // cannot be silently overwritten by a stale retry (or vice versa).
    const [current] = await db
      .select({ status: deadLetterQueue.status })
      .from(deadLetterQueue)
      .where(and(
        eq(deadLetterQueue.id, id),
        eq(deadLetterQueue.tenantId, ctx.tenantId),
      ))
      .limit(1);

    if (!current) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 });
    }

    if (action === 'retry') {
      const [updated] = await db
        .update(deadLetterQueue)
        .set({
          status: 'pending',
          attempts: 0,
          resolvedAt: null,
        })
        .where(and(
          eq(deadLetterQueue.id, id),
          eq(deadLetterQueue.tenantId, ctx.tenantId),
          eq(deadLetterQueue.status, current.status)
        ))
        .returning();

      if (!updated) {
        return NextResponse.json(
          { error: `Job status changed concurrently — cannot retry from '${current.status}'. Reload and retry.` },
          { status: 409 },
        );
      }

      return NextResponse.json({ ok: true, message: 'Job queued for retry' });
    }

    if (action === 'resolve') {
      const [updated] = await db
        .update(deadLetterQueue)
        .set({
          status: 'resolved',
          resolvedAt: new Date(),
          resolvedBy: ctx.userId,
          resolution: resolution || 'Manually resolved',
        })
        .where(and(
          eq(deadLetterQueue.id, id),
          eq(deadLetterQueue.tenantId, ctx.tenantId),
          eq(deadLetterQueue.status, current.status)
        ))
        .returning();

      if (!updated) {
        return NextResponse.json(
          { error: `Job status changed concurrently — cannot resolve from '${current.status}'. Reload and retry.` },
          { status: 409 },
        );
      }

      return NextResponse.json({ ok: true, message: 'Job resolved' });
    }

    if (action === 'delete') {
      await db
        .delete(deadLetterQueue)
        .where(and(
          eq(deadLetterQueue.id, id),
          eq(deadLetterQueue.tenantId, ctx.tenantId)
        ));

      return NextResponse.json({ ok: true, message: 'Job deleted' });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
 
 
  } catch (err) {
    await logError({ error: err, context: 'dead-letter PATCH', requestMethod: 'PATCH' });
    return apiError(err);
  }
});