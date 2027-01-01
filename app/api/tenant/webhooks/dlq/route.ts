/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import * as dlq from '@/lib/webhooks/dlq';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { webhookDlqActionBodySchema } from '@/lib/api/schemas/rest-4';
import { apiFail } from '@/lib/api/api-envelope';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';

/**
 * GET /api/tenant/webhooks/dlq — List dead letter queue entries
 * Query params: limit, offset, status
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // finder4 #7: webhook target URLs are credentials (catch-hook URLs carry
    // tokens), and deliveries and dead letters carry payloads. Reads are admin-only,
    // like every write here.
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const { searchParams } = new URL(request.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 200 });
    const status = searchParams.get('status') || undefined;

    const { entries, total } = await dlq.listDLQEntries(ctx.tenantId, { limit, offset: offset, status });
    const stats = await dlq.getDLQStats(ctx.tenantId);

    return NextResponse.json({
      data: entries,
      total,
      limit,
      offset,
      hasMore: offset + entries.length < total,
      stats,
    });
 
 
  } catch (err) {
    return apiError(err);
  }
});

/**
 * POST /api/tenant/webhooks/dlq — Retry or purge DLQ entries
 * Body: { action: 'retry' | 'retry_all' | 'purge' | 'purge_old', ids?: string[], days?: number }
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'webhooks', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #3000: retry/retry_all/purge/purge_old mutate the delivery queue —
    // admin-only, exactly like the webhooks/retry and webhooks/[id] twins.
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const parsed = validateBody(webhookDlqActionBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { action, ids, days } = parsed.data;

    switch (action) {
      case 'retry': {
        if (!ids || !Array.isArray(ids) || ids.length === 0) {
          return NextResponse.json({ error: 'ids array is required' }, { status: 400 });
        }
        if (ids.length > 50) {
          return NextResponse.json(apiFail('BATCH_TOO_LARGE', 'At most 50 ids per request'), { status: 400 });
        }
        // Tenant-scoped: entries belonging to other tenants are skipped
        const { succeeded, failed } = await dlq.bulkRetryDLQ(ids, ctx.tenantId);
        return NextResponse.json({ succeeded, failed });
      }

      case 'retry_all': {
        const { entries } = await dlq.listDLQEntries(ctx.tenantId, { limit: 50, offset: 0, status: 'pending' });
 
 
        const entryIds = entries.map((e) => e.id);
        if (entryIds.length === 0) {
          return NextResponse.json({ succeeded: 0, failed: 0, message: 'No pending DLQ entries' });
        }
        const { succeeded, failed } = await dlq.bulkRetryDLQ(entryIds, ctx.tenantId);
        return NextResponse.json({ succeeded, failed, total: entryIds.length });
      }

      case 'purge': {
        if (!ids || !Array.isArray(ids) || ids.length === 0) {
          return NextResponse.json({ error: 'ids array is required' }, { status: 400 });
        }
        if (ids.length > 50) {
          return NextResponse.json(apiFail('BATCH_TOO_LARGE', 'At most 50 ids per request'), { status: 400 });
        }
        let purged = 0;
        for (const id of ids) {
          const result = await dlq.purgeDLQEntry(id, ctx.tenantId);
          if (result) purged++;
        }
        return NextResponse.json({ purged });
      }

      case 'purge_old': {
        const daysOld = days || 30;
        // Tenant-scoped: never purge other tenants' entries from a tenant route
        const purged = await dlq.purgeOldDLQEntries(daysOld, ctx.tenantId);
        return NextResponse.json({ purged, daysOld });
      }

      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
 
 
  } catch (err) {
    return apiError(err);
  }
});
