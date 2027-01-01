/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiFail } from '@/lib/api/api-envelope';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { integrations } from '@/drizzle/schema';
import { webhookQueue } from '@/drizzle/schema/support';
import { eq, and, desc, sql, inArray } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parsePageLimit } from '@/lib/api/query-params';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // finder4 #7: webhook target URLs are credentials (catch-hook URLs carry
    // tokens), and deliveries and dead letters carry payloads. Reads are admin-only,
    // like every write here.
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const { searchParams } = new URL(req.url);
    const { page, limit, offset } = parsePageLimit(searchParams, { defaultLimit: 50, maxLimit: 100 });
    const statusFilter = searchParams.get('status');
    const eventFilter = searchParams.get('event');

    // Get the tenant's webhook integration IDs
    const tenantWebhooks = await db.select({ id: integrations.id })
      .from(integrations)
      .where(and(
        eq(integrations.tenantId, ctx.tenantId),
        eq(integrations.type, 'webhook')
      ));

    const webhookIds = tenantWebhooks.map(w => w.id);
    if (!webhookIds.length) {
      return NextResponse.json({ data: [], total: 0, page, limit });
    }

    // Build conditions
    const conditions = [inArray(webhookQueue.webhookId, webhookIds)];
    if (statusFilter) {
      conditions.push(eq(webhookQueue.status, statusFilter));
    }
    if (eventFilter) {
      conditions.push(sql`(webhook_queue.payload->>'event') = ${eventFilter}`);
    }

    // Count total
    const [countResult] = await db.select({ count: sql<number>`count(*)::int` })
      .from(webhookQueue)
      .where(and(...conditions));

    // Fetch paginated logs
    const logs = await db.select({
      id: webhookQueue.id,
      url: webhookQueue.url,
      status: webhookQueue.status,
      attempt: webhookQueue.attempt,
      responseStatus: webhookQueue.responseStatus,
      deliveredAt: webhookQueue.deliveredAt,
      createdAt: webhookQueue.createdAt,
      errorMessage: webhookQueue.errorMessage,
      payload: webhookQueue.payload,
    })
      .from(webhookQueue)
      .where(and(...conditions))
      .orderBy(desc(webhookQueue.createdAt))
      .limit(limit)
      .offset(offset);

    // Extract event type from payload
    const data = logs.map(log => ({
      id: log.id,
      url: log.url,
      status: log.status,
      attempt: log.attempt,
      responseStatus: log.responseStatus,
      deliveredAt: log.deliveredAt,
      createdAt: log.createdAt,
      errorMessage: log.errorMessage,
      eventType: (log.payload as Record<string, unknown>)?.['event'] || null,
    }));

    return NextResponse.json({
      data,
      total: countResult?.count ?? 0,
      page,
      limit,
    });
  } catch (err: unknown) { return apiError(err); }
});
