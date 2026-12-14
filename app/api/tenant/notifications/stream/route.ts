/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest } from 'next/server';
import { logError } from '@/lib/errors-server';
import { requireAuth } from '@/lib/auth/middleware';
import { requireFeatureFlag } from '@/lib/feature-flags';
import { withTenantDb } from '@/lib/db';
import { withoutPinnedConnection } from '@/lib/db/request-connection';
import { notifications } from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof Response) return ctx;
    const flagDenied = await requireFeatureFlag('realtime-notifications', {
      tenantId: ctx.tenantId, userId: ctx.userId,
    });
    if (flagDenied) return flagDenied;

    const tid = ctx.tenantId;
    const uid = ctx.userId;

    // SSE headers
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        let consecutiveErrors = 0;
        let closed = false;

        const closeStream = () => {
          if (closed) return;
          closed = true;
          try { controller.close(); } catch { /* already closed */ }
        };

        const sendUnread = async () => {
          try {
            // This callback outlives the request: the interval keeps the
            // request's AsyncLocalStorage pin in its context, but that client
            // was released when the handler returned. Exit the pin and open a
            // fresh tenant transaction for every tick so the read runs on a
            // connection this stream actually owns (RLS GUCs set with SET
            // LOCAL). Running through the stale pin queried a released client
            // and contributed to pool exhaustion / connection timeouts.
            const [row] = await withoutPinnedConnection(() =>
              withTenantDb(tid, uid, (tx) => tx.select({
                count: sql<number>`COUNT(*)::int`,
              })
              .from(notifications)
              .where(and(
                eq(notifications.tenantId, tid),
                eq(notifications.userId, uid),
                isNull(notifications.readAt),
                isNull(notifications.deletedAt),
              ))));

            const data = JSON.stringify({ type: 'unread', count: row?.count ?? 0 });
            controller.enqueue(encoder.encode(`data: ${data}\n\n`));
            consecutiveErrors = 0;
          } catch (streamErr) {
            consecutiveErrors++;
            void logError({ error: streamErr, context: 'tenant/notifications/stream send-unread-count', level: 'warning' });
            if (consecutiveErrors >= 3) {
              clearInterval(interval);
              clearInterval(keepalive);
              closeStream();
            }
          }
        };

        const interval = setInterval(sendUnread, 30000);
        const keepalive = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
          } catch {
            // client disconnected
          }
        }, 10000);

        await sendUnread();

        request.signal.addEventListener('abort', () => {
          clearInterval(interval);
          clearInterval(keepalive);
          closeStream();
        });
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-store',
        'Connection': 'keep-alive',
      },
    });
  } catch (err) {
    void logError({ error: err, context: 'tenant/notifications/stream auth', level: 'warning' });
    return new Response('Unauthorized', { status: 401 });
  }
});
