/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Public booking link (#4628).
 *
 *   GET  /api/public/booking/[slug]  → link info a guest may see
 *   POST /api/public/booking/[slug]  → claim a slot
 *
 * No auth: the slug is the only credential. Every failure mode (bad slug,
 * unknown slug, inactive link) answers the same 404 so a probe cannot
 * enumerate which booking pages exist. The tenant is resolved from the slug
 * inside the service, never from the request.
 */
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit } from '@/lib/rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { publicBookingCreateSchema } from '@/lib/api/schemas/booking';
import { getPublicBookingLink } from '@/lib/booking/service';
import { apiFail } from '@/lib/api/api-envelope';
import { createBooking } from '@/lib/booking/create';
import { apiError } from '@/lib/api-error';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  // M2: an anonymous endpoint with no catch answered a bare Next 500 for any
  // throw (Redis, DB). apiError maps it and keeps the detail in the log.
  try {
    const limited = await checkRateLimit(request, { action: 'public_booking_view', max: 60, windowMinutes: 5 });
    if (limited) return limited;

    const { slug } = await params;
    const link = await getPublicBookingLink(slug);
    if (!link) return NextResponse.json(apiFail('NOT_FOUND', 'Booking page not found'), { status: 404 });
    return NextResponse.json({ link });
  } catch (err) {
    return apiError(err, 'Could not load the booking page');
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  // M2: bad JSON (InvalidJsonBodyError) is now a 400 and a DB failure in
  // createBooking a mapped 500, instead of a bare Next 500.
  try {
    const limited = await checkRateLimit(request, { action: 'public_booking_create', max: 10, windowMinutes: 10 });
    if (limited) return limited;

    const { slug } = await params;
    const body = await readJsonBody(request);
    const validated = validateBody(publicBookingCreateSchema, body);
    if (validated instanceof NextResponse) return validated;

    const input = validated.data;
    const result = await createBooking(slug, {
      guestName: input.guest_name,
      guestEmail: input.guest_email,
      guestPhone: input.guest_phone,
      guestTimezone: input.guest_timezone,
      notes: input.notes,
      startTime: new Date(input.start_time),
    });

    if (!result.ok) {
      if (result.reason === 'not_found') {
        return NextResponse.json(apiFail('NOT_FOUND', 'Booking page not found'), { status: 404 });
      }
      if (result.reason === 'slot_taken') {
        return NextResponse.json(apiFail('SLOT_TAKEN', 'That time was just booked. Please pick another slot.'), { status: 409 });
      }
      if (result.reason === 'contact_limit') {
        // finder4 #6: the workspace is at its plan's contact limit. The guest gets a
        // plain answer; the plan detail is the workspace's business, not theirs.
        return NextResponse.json(apiFail('BOOKING_UNAVAILABLE', 'This booking page cannot take new bookings right now.'), { status: 409 });
      }
      return NextResponse.json(apiFail('INVALID_SLOT', 'That time is not available.'), { status: 400 });
    }

    // Only the fields a guest needs to see their own confirmation.
    return NextResponse.json(
      {
        booking: {
          id: result.bookingId,
          title: result.title,
          start_time: result.start.toISOString(),
          end_time: result.end.toISOString(),
          host_name: result.hostName,
          seller_name: result.tenantName,
          status: 'confirmed',
        },
      },
      { status: 201 },
    );
  } catch (err) {
    return apiError(err, 'Could not complete the booking');
  }
}
