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
import { webhookQueue } from '@/drizzle/schema/support';
import { integrations } from '@/drizzle/schema';
import { eq, and, desc, sql, isNull } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';

 
 
export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // finder4 #7: webhook target URLs are credentials (catch-hook URLs carry
    // tokens), and deliveries and dead letters carry payloads. Reads are admin-only,
    // like every write here.
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });
    const { id } = await params;

    const data = await db
      .select({
        id: webhookQueue.id,
        event: sql<string>`${webhookQueue.payload}->>'event'`,
        status: webhookQueue.status,
        response_code: webhookQueue.responseStatus,
        attempts: webhookQueue.attempt,
        delivered_at: webhookQueue.deliveredAt,
        next_retry_at: webhookQueue.nextRetryAt,
        created_at: webhookQueue.createdAt
      })
      .from(webhookQueue)
      // #4302: webhook_queue.webhook_id references integrations(id) (the rows
      // WHERE type='webhook'), not the legacy `webhooks` table. Joining
      // `webhooks` here meant the inner join matched nothing, so a webhook with
      // deliveries always showed an empty log.
      .innerJoin(integrations, eq(integrations.id, webhookQueue.webhookId))
      .where(and(
        eq(webhookQueue.webhookId, id),
        eq(webhookQueue.tenantId, ctx.tenantId),
        eq(integrations.type, 'webhook'),
        eq(integrations.tenantId, ctx.tenantId),
        isNull(integrations.deletedAt),
      ))
      .orderBy(desc(webhookQueue.createdAt))
      .limit(50);

    return NextResponse.json({ data });
 
 
  } catch (err) { return apiError(err); }
});
