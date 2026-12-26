/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateMeetingSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { meetings, contacts } from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { withConcurrencyGuard } from '@/lib/concurrency';
import { updatedAtMs } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { removeMeetingFromCalendar, syncMeetingToCalendar } from '@/lib/calendar-sync/service';

export const GET = withApiRoute(async (_request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(_request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'meetings.view');
    if (deny) return deny;

    const { id } = await params;

    const [row] = await db.select({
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
      contact_name: sql<string>`COALESCE(${contacts.firstName} || ' ' || ${contacts.lastName}, '')`,
    })
    .from(meetings)
    .leftJoin(contacts, eq(contacts.id, meetings.contactId))
    .where(and(eq(meetings.id, id), eq(meetings.tenantId, ctx.tenantId), isNull(meetings.deletedAt)))
    .limit(1);

    if (!row) return NextResponse.json({ error: 'Meeting not found' }, { status: 404 });
    // #5061: this explicit selection still carried the tenant key.
    const { tenantId: _tenantId, ...safeRow } = row as typeof row & { tenantId?: string };
    return NextResponse.json({ data: safeRow });
  } catch (err: unknown) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(request, 'meetings', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'meetings.create');
    if (deny) return deny;

    const { id } = await params;
    const body = await readJsonBody(request);
    const validated = validateBody(updateMeetingSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const [existing] = await db.select({ id: meetings.id, updatedAt: meetings.updatedAt })
      .from(meetings)
      .where(and(eq(meetings.id, id), eq(meetings.tenantId, ctx.tenantId), isNull(meetings.deletedAt)))
      .limit(1);

    if (!existing) return NextResponse.json({ error: 'Meeting not found' }, { status: 404 });

    const updates: Partial<typeof meetings.$inferInsert> = { updatedAt: new Date() };
    if (v.title !== undefined) updates.title = v.title;
    if (v.description !== undefined) updates.description = v.description ?? null;
    if (v.start_time !== undefined) updates.startTime = new Date(v.start_time);
    if (v.end_time !== undefined) updates.endTime = v.end_time ? new Date(v.end_time) : null;
    if (v.location !== undefined) updates.location = v.location ?? null;
    if (v.meeting_url !== undefined) updates.meetingUrl = v.meeting_url ?? null;
    if (v.contact_id !== undefined) updates.contactId = v.contact_id ?? null;
    if (v.deal_id !== undefined) updates.dealId = v.deal_id ?? null;
    if (v.status !== undefined) updates.status = v.status;

    const [updated] = await withConcurrencyGuard(
      () => db.update(meetings)
        .set(updates)
        .where(and(eq(meetings.id, id), updatedAtMs(meetings, existing.updatedAt!), isNull(meetings.deletedAt)))
        .returning(),
      'Meeting',
      existing.updatedAt!,
    );

    // Keep the external event in step: a cancellation removes it, any other
    // edit pushes the new values. Best effort — the local write already won.
    try {
      if (v.status === 'cancelled') await removeMeetingFromCalendar(ctx.tenantId, id);
      else await syncMeetingToCalendar(ctx.tenantId, id);
    } catch (syncErr) {
      void logError({ error: syncErr, context: 'tenant/meetings/[id] PATCH calendar push', level: 'warning' });
    }

    const { tenantId: _tenantId, ...safeUpdated } = (updated ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeUpdated });
  } catch (err: unknown) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (_request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(_request, 'meetings', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(_request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'meetings.create');
    if (deny) return deny;

    const { id } = await params;

    const [existing] = await db.select({ id: meetings.id })
      .from(meetings)
      .where(and(eq(meetings.id, id), eq(meetings.tenantId, ctx.tenantId), isNull(meetings.deletedAt)))
      .limit(1);

    if (!existing) return NextResponse.json({ error: 'Meeting not found' }, { status: 404 });

    // Remove the external event while the row is still readable. A calendar
    // failure must not block deleting the meeting from NuCRM.
    try {
      await removeMeetingFromCalendar(ctx.tenantId, id);
    } catch (syncErr) {
      void logError({ error: syncErr, context: 'tenant/meetings/[id] DELETE calendar removal', level: 'warning' });
    }

    // #3342 (#3194 doctrine): the read above only proves the row was right a
    // moment ago, and a bare `WHERE id` put tenancy entirely on it — this was
    // the family's worst remaining offender, an id-only write on a
    // tenant-scoped table with no read-back. Re-assert the conditions the read
    // vetted; an empty read-back means the row moved or was tombstoned in the
    // gap: 404, nothing claimed, no false `ok: true`.
    const [tombstoned] = await db.update(meetings)
      .set({ deletedAt: new Date() })
      .where(and(
        eq(meetings.id, id),
        eq(meetings.tenantId, ctx.tenantId),
        isNull(meetings.deletedAt)
      ))
      .returning({ id: meetings.id });

    if (!tombstoned) return NextResponse.json({ error: 'Meeting not found' }, { status: 404 });

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    return apiError(err);
  }
});
