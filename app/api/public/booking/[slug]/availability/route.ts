/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Public availability for a booking link (#4628).
 *
 *   GET /api/public/booking/[slug]/availability?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * The range is bounded server-side (default 14 days, max 31) and the slots are
 * computed from the link's weekly window minus connected-calendar events,
 * meetings and confirmed bookings. Only slot instants leave the server: no
 * ids, no tenant, no calendar event titles.
 */
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit } from '@/lib/rate-limit';
import { validateQuery } from '@/lib/api/validate';
import { bookingAvailabilityQuerySchema } from '@/lib/api/schemas/booking';
import { getAvailability } from '@/lib/booking/service';
import { apiFail } from '@/lib/api/api-envelope';
import { apiError } from '@/lib/api-error';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  // M2: map any throw (Redis, DB) through apiError instead of a bare Next 500.
  try {
    const limited = await checkRateLimit(request, { action: 'public_booking_availability', max: 60, windowMinutes: 5 });
    if (limited) return limited;

    const { slug } = await params;
    const { searchParams } = new URL(request.url);
    const query = validateQuery(bookingAvailabilityQuerySchema, {
      from: searchParams.get('from') ?? undefined,
      to: searchParams.get('to') ?? undefined,
    });
    if (query instanceof NextResponse) return query;

    const result = await getAvailability(slug, query.data);
    if (!result) return NextResponse.json(apiFail('NOT_FOUND', 'Booking page not found'), { status: 404 });

    return NextResponse.json({
      link: result.link,
      range: result.range,
      slots: result.slots.map((slot) => ({ start: slot.start.toISOString(), end: slot.end.toISOString() })),
    });
  } catch (err) {
    return apiError(err, 'Could not load availability');
  }
}
