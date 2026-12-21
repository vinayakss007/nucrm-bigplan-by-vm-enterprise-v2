/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4628 — tenant-side booking-link management and the request contracts.
 *
 * The route assertions are deliberately structural: permissions and tenant
 * filters are the properties that must not be lost in a refactor, and a
 * mocked DB would happily keep answering if they were.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createBookingLinkSchema,
  updateBookingLinkSchema,
  publicBookingCreateSchema,
} from '@/lib/api/schemas/booking';

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const VALID_LINK = {
  slug: 'intro-call',
  title: 'Intro call',
  duration_minutes: 30,
  buffer_minutes: 0,
  timezone: 'UTC',
  availability: { timezone: 'UTC', days: { mon: [{ start: '09:00', end: '17:00' }] } },
};

describe('booking link schemas', () => {
  it('accepts a valid link and applies duration defaults', () => {
    const parsed = createBookingLinkSchema.parse({
      slug: 'Intro-Call',
      title: 'Intro call',
      timezone: 'UTC',
      availability: VALID_LINK.availability,
    });
    expect(parsed.slug).toBe('intro-call');
    expect(parsed.duration_minutes).toBe(30);
    expect(parsed.buffer_minutes).toBe(0);
  });

  it('rejects malformed slugs', () => {
    for (const slug of ['-leading', 'trailing-', 'has space', 'under_score', 'x'.repeat(65)]) {
      expect(createBookingLinkSchema.safeParse({ ...VALID_LINK, slug }).success).toBe(false);
    }
  });

  it('rejects an invalid timezone, inverted window and unknown weekday', () => {
    expect(
      createBookingLinkSchema.safeParse({ ...VALID_LINK, timezone: 'Not/AZone' }).success,
    ).toBe(false);
    expect(
      createBookingLinkSchema.safeParse({
        ...VALID_LINK,
        availability: { timezone: 'UTC', days: { mon: [{ start: '17:00', end: '09:00' }] } },
      }).success,
    ).toBe(false);
    expect(
      createBookingLinkSchema.safeParse({
        ...VALID_LINK,
        availability: { timezone: 'UTC', days: { funday: [{ start: '09:00', end: '17:00' }] } },
      }).success,
    ).toBe(false);
  });

  it('rejects an empty or over-long update', () => {
    expect(updateBookingLinkSchema.safeParse({}).success).toBe(false);
    expect(updateBookingLinkSchema.safeParse({ is_active: false }).success).toBe(true);
    expect(updateBookingLinkSchema.safeParse({ duration_minutes: 481 }).success).toBe(false);
  });
});

describe('public booking payload', () => {
  it('accepts a well-formed request', () => {
    const parsed = publicBookingCreateSchema.parse({
      guest_name: 'Grace Hopper',
      guest_email: 'grace@example.com',
      start_time: '2026-01-05T10:00:00.000Z',
    });
    expect(parsed.guest_timezone).toBe('UTC');
  });

  it('rejects a bad email, a missing/invalid start and oversized notes', () => {
    expect(
      publicBookingCreateSchema.safeParse({ guest_name: 'G', guest_email: 'not-an-email', start_time: '2026-01-05T10:00:00.000Z' }).success,
    ).toBe(false);
    expect(
      publicBookingCreateSchema.safeParse({ guest_name: 'G', guest_email: 'g@example.com' }).success,
    ).toBe(false);
    expect(
      publicBookingCreateSchema.safeParse({ guest_name: 'G', guest_email: 'g@example.com', start_time: 'tomorrow' }).success,
    ).toBe(false);
    expect(
      publicBookingCreateSchema.safeParse({
        guest_name: 'G',
        guest_email: 'g@example.com',
        start_time: '2026-01-05T10:00:00.000Z',
        notes: 'x'.repeat(2001),
      }).success,
    ).toBe(false);
  });
});

describe('tenant booking routes', () => {
  const links = read('app/api/tenant/booking-links/route.ts');
  const linkById = read('app/api/tenant/booking-links/[id]/route.ts');
  const bookings = read('app/api/tenant/bookings/route.ts');

  it('gate link management behind calendar.manage and rate-limit mutations', () => {
    for (const source of [links, linkById]) {
      expect(source).toContain("requirePerm(ctx, 'calendar.manage')");
      expect(source).toContain('rateLimitMutating(request, ');
    }
    expect(bookings).toContain("requirePerm(ctx, 'meetings.view')");
  });

  it('filter by the session tenant on every statement', () => {
    expect(links).toContain('eq(bookingLinks.tenantId, ctx.tenantId)');
    expect(linkById).toContain('eq(bookingLinks.tenantId, ctx.tenantId)');
    expect(bookings).toContain('eq(bookings.tenantId, ctx.tenantId)');
  });

  it('soft-delete instead of hard delete so the slug can be reused safely', () => {
    expect(linkById).toMatch(/set\(\{ deletedAt: new Date\(\)/);
  });
});

describe('public booking routes', () => {
  it('rate-limit every handler with a unique action before doing any work', () => {
    const route = read('app/api/public/booking/[slug]/route.ts');
    const availability = read('app/api/public/booking/[slug]/availability/route.ts');
    const actions = [...`${route}\n${availability}`.matchAll(/action: '([^']+)'/g)].map((m) => m[1]);
    expect(actions).toEqual(['public_booking_view', 'public_booking_create', 'public_booking_availability']);
    expect(new Set(actions).size).toBe(actions.length);

    const viewAt = route.indexOf("action: 'public_booking_view'");
    expect(viewAt).toBeGreaterThan(-1);
    expect(viewAt).toBeLessThan(route.indexOf('getPublicBookingLink('));
    const createAt = route.indexOf("action: 'public_booking_create'");
    expect(createAt).toBeLessThan(route.indexOf('createBooking('));
    expect(availability.indexOf("action: 'public_booking_availability'")).toBeLessThan(
      availability.indexOf('getAvailability('),
    );
  });

  it('never reads a tenant or host from the request', () => {
    const sources = [
      read('app/api/public/booking/[slug]/route.ts'),
      read('app/api/public/booking/[slug]/availability/route.ts'),
    ];
    for (const source of sources) {
      expect(source).not.toMatch(/searchParams\.get\(['"]tenant/);
      expect(source).not.toMatch(/tenantId\s*[:=]\s*(body|input|searchParams)/);
    }
  });
});
