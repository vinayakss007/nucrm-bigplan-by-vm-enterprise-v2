/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { syncCalendarEvents } from '@/lib/calendar-sync/service';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { calendarSyncRunBodySchema } from '@/lib/api/schemas/rest-2';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'calendarSync', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'calendar.manage');
    if (deny) return deny;

    const parsed = validateBody(calendarSyncRunBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { provider: providerType, from, to } = parsed.data;

    const fromDate = from ? new Date(from) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const toDate = to ? new Date(to) : new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);

    const result = await syncCalendarEvents(ctx.tenantId, ctx.userId, providerType, fromDate, toDate);

    return NextResponse.json({ ok: true, result });
  } catch (err: unknown) {
    void logError({ error: err, context: 'tenant/calendar-sync/sync POST' });
    return NextResponse.json({ error: 'Sync failed' }, { status: 500 });
  }
});
