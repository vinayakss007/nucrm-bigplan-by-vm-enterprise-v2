/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { scheduledReports } from '@/drizzle/schema';
import { eq, desc, and, isNull } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { scheduledReportCreateBodySchema } from '@/lib/api/schemas/rest-2';
import { withApiRoute } from '@/lib/api/with-api-route';
import { rateLimitRead } from '@/lib/api/read-rate-limit';
import { addMonthsClamped } from '@/lib/billing/recurrence-date';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';

// #1838: wrapped in withApiRoute so requireAuth()'s setTenantContext() and
// the tenant queries below share one pinned connection (RLS isolation).
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitRead(request, 'analytics');
    if (limited) return limited;
    // #2713: requireTenantCtx()'s refusal is a redirect() THROW, which this
    // handler's own catch reported as a 500. requireAuth answers 401.
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'reports.view');
    if (deny) return deny;

    // Soft-deleted schedules (deletedAt) must not keep showing up as active
    // entries in the analytics/reporting list (#2236).
    const reports = await db.select().from(scheduledReports)
      .where(and(eq(scheduledReports.tenantId, ctx.tenantId), isNull(scheduledReports.deletedAt)))
      .orderBy(desc(scheduledReports.createdAt));

    return NextResponse.json({ data: stripTenantIdMany(reports) });
  } catch (error) {
    void logError({ error, context: 'tenant/analytics/scheduled-reports GET' });
    return NextResponse.json({ error: 'Failed to fetch reports' }, { status: 500 });
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'analytics', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'reports.create');
    if (deny) return deny;

    const parsed = validateBody(scheduledReportCreateBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { name, type, frequency, recipients, config } = parsed.data;

    const [report] = await db.insert(scheduledReports).values({
      id: uuid(),
      tenantId: ctx.tenantId,
      name,
      type,
      frequency,
      recipients: recipients || [],
      config: config || {},
      lastRunAt: null,
      nextRunAt: calculateNextRun(frequency),
      status: 'active',
      createdBy: ctx.userId,
    }).returning();

    return NextResponse.json({ data: stripTenantId(report) }, { status: 201 });
  } catch (error) {
    void logError({ error, context: 'tenant/analytics/scheduled-reports POST' });
    return NextResponse.json({ error: 'Failed to create report' }, { status: 500 });
  }
});

export function calculateNextRun(frequency: string, now: Date = new Date()): Date {
  switch (frequency) {
    case 'hourly':
      return new Date(now.getTime() + 60 * 60 * 1000);
    case 'daily':
      return new Date(now.getTime() + 24 * 60 * 60 * 1000);
    case 'weekly':
      return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    case 'monthly':
      return addMonthsClamped(now, 1);
    default:
      return new Date(now.getTime() + 24 * 60 * 60 * 1000);
  }
}
