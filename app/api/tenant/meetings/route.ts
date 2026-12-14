/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createMeetingSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { db } from '@/drizzle/db';
import { meetings, contacts } from '@/drizzle/schema';
import { eq, and, isNull, gte, lte, sql, asc } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { logError } from '@/lib/errors-server';
import { syncMeetingToCalendar } from '@/lib/calendar-sync/service';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'meetings.view');
    if (deny) return deny;

    const { searchParams } = new URL(request.url);
    const start = searchParams.get('start');
    const end = searchParams.get('end');
    const status = searchParams.get('status');
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 100, maxLimit: 500 });

    const filters = [
      eq(meetings.tenantId, ctx.tenantId),
      isNull(meetings.deletedAt)
    ];

    if (start) {
      const startDate = new Date(start);
      if (Number.isNaN(startDate.getTime())) {
        return NextResponse.json({ error: 'Invalid "start" date' }, { status: 400 });
      }
      filters.push(gte(meetings.startTime, startDate));
    }
    if (end) {
      const endDate = new Date(`${end}T23:59:59`);
      if (Number.isNaN(endDate.getTime())) {
        return NextResponse.json({ error: 'Invalid "end" date' }, { status: 400 });
      }
      filters.push(lte(meetings.startTime, endDate));
    }
    if (status) {
      filters.push(eq(meetings.status, status));
    }

    const [countResult] = await db.select({ count: sql<number>`count(*)::int` })
      .from(meetings)
      .where(and(...filters));

    const data = await db.select({
      id: meetings.id,
      tenantId: meetings.tenantId,
      userId: meetings.userId,
      contactId: meetings.contactId,
      dealId: meetings.dealId,
      title: meetings.title,
      description: meetings.description,
      startTime: meetings.startTime,
      endTime: meetings.endTime,
      location: meetings.location,
      meetingUrl: meetings.meetingUrl,
      status: meetings.status,
      createdAt: meetings.createdAt,
      updatedAt: meetings.updatedAt,
      contact_name: sql<string>`COALESCE(${contacts.firstName} || ' ' || ${contacts.lastName}, '')`
    })
    .from(meetings)
    .leftJoin(contacts, eq(contacts.id, meetings.contactId))
    .where(and(...filters))
    .orderBy(asc(meetings.startTime))
    .limit(limit)
    .offset(offset);

    // Map camelCase to snake_case for frontend compatibility
    return NextResponse.json({
      data: data.map(m => ({
        id: m.id,
        tenant_id: m.tenantId,
        user_id: m.userId,
        contact_id: m.contactId,
        deal_id: m.dealId,
        title: m.title,
        description: m.description,
        start_time: m.startTime,
        end_time: m.endTime,
        location: m.location,
        meeting_url: m.meetingUrl,
        status: m.status,
        created_at: m.createdAt,
        updated_at: m.updatedAt,
        contact_name: m.contact_name,
      })),
      total: countResult?.count ?? 0,
      limit,
      offset,
      hasMore: offset + data.length < (countResult?.count ?? 0),
    });
 
 
  } catch (err) { 
    return apiError(err); 
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'meetings', 'post');
    if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'meetings.create');
    if (deny) return deny;

    const body = await readJsonBody(request);
    const validated = validateBody(createMeetingSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    
    const endTime = v.end_time || new Date(new Date(v.start_time).getTime() + 3600000).toISOString();
    
    const [row] = await db.insert(meetings).values({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      contactId: v.contact_id || null,
      dealId: v.deal_id || null,
      title: v.title,
      description: v.description || null,
      startTime: new Date(v.start_time),
      endTime: new Date(endTime),
      location: v.location || null,
      meetingUrl: v.meeting_url || null,
      status: v.status || 'scheduled',
    }).returning();

    // Mirror the meeting into the connected calendar when there is one. A
    // calendar failure must never lose the meeting that was just stored.
    try {
      await syncMeetingToCalendar(ctx.tenantId, row!.id);
    } catch (syncErr) {
      void logError({ error: syncErr, context: 'tenant/meetings POST calendar push', level: 'warning' });
    }

    // WORKFLOW-C: the meeting.created trigger the builder offers now actually
    // fires, through the same schedule path the contacts route uses (#4624).
    const { scheduleAutomations } = await import('@/lib/automation/schedule');
    scheduleAutomations({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      event: 'meeting.created',
      data: {
        meeting_id: row!.id,
        title: row!.title,
        start_time: row!.startTime?.toISOString(),
        contact_id: row!.contactId,
        deal_id: row!.dealId,
      },
      contactId: row!.contactId ?? undefined,
      dealId: row!.dealId ?? undefined,
    }).catch((err) => logError({ error: err, context: 'tenant/meetings scheduleAutomations meeting.created' }));

    return NextResponse.json({ data: { id: row!.id, tenantId: row!.tenantId, userId: row!.userId, contact_id: row!.contactId ?? null, deal_id: row!.dealId ?? null, title: row!.title, description: row!.description, start_time: (row!.startTime ?? new Date()).toISOString(), end_time: (row!.endTime ?? new Date()).toISOString(), location: row!.location ?? null, meeting_url: row!.meetingUrl ?? null, status: row!.status, created_at: (row!.createdAt ?? new Date()).toISOString(), updated_at: row!.updatedAt?.toISOString() } }, { status: 201 });
 
 
  } catch (err) { 
    return apiError(err); 
  }
});
