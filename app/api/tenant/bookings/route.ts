/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Tenant-side booking list (#4628).
 *
 *   GET /api/tenant/bookings?limit=&offset=
 *
 * Read-only for v1: what a booking created is a meeting, so reschedules and
 * cancellations stay in the meetings flow the calendar sync already owns.
 */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { bookings, bookingLinks, contacts } from '@/drizzle/schema';
import { and, eq, isNull, desc, sql } from 'drizzle-orm';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { parseLimitOffset } from '@/lib/api/query-params';
import { withApiRoute } from '@/lib/api/with-api-route';

export const GET = withApiRoute(async (request: NextRequest) => {
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  const deny = requirePerm(ctx, 'meetings.view');
  if (deny) return deny;

  const { searchParams } = new URL(request.url);
  const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 200 });

  const filters = [eq(bookings.tenantId, ctx.tenantId), isNull(bookings.deletedAt)];

  const [countResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(bookings)
    .where(and(...filters));

  const rows = await db
    .select({
      id: bookings.id,
      startTime: bookings.startTime,
      endTime: bookings.endTime,
      status: bookings.status,
      guestName: bookings.guestName,
      guestEmail: bookings.guestEmail,
      guestTimezone: bookings.guestTimezone,
      notes: bookings.notes,
      createdAt: bookings.createdAt,
      linkId: bookingLinks.id,
      linkTitle: bookingLinks.title,
      linkSlug: bookingLinks.slug,
      contactId: contacts.id,
      contactFirstName: contacts.firstName,
      contactLastName: contacts.lastName,
    })
    .from(bookings)
    .leftJoin(bookingLinks, eq(bookingLinks.id, bookings.bookingLinkId))
    .leftJoin(contacts, eq(contacts.id, bookings.contactId))
    .where(and(...filters))
    .orderBy(desc(bookings.startTime))
    .limit(limit)
    .offset(offset);

  return NextResponse.json({
    data: rows.map((row) => ({
      id: row.id,
      start_time: row.startTime,
      end_time: row.endTime,
      status: row.status,
      guest_name: row.guestName,
      guest_email: row.guestEmail,
      guest_timezone: row.guestTimezone,
      notes: row.notes,
      created_at: row.createdAt,
      booking_link: row.linkId ? { id: row.linkId, title: row.linkTitle, slug: row.linkSlug } : null,
      contact: row.contactId
        ? { id: row.contactId, name: `${row.contactFirstName ?? ''} ${row.contactLastName ?? ''}`.trim() }
        : null,
    })),
    total: countResult?.count ?? 0,
    limit,
    offset,
  });
});
