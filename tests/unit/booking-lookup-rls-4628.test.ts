/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4628 — the anonymous booking lookup must be narrow and its GUC must not
 * survive a pooled checkout.
 *
 * A mocked db answers whatever it is told, so these tests pin the CONTEXT
 * instead of rows: the policy arm matches exactly one slug, it grants SELECT
 * and nothing else, it never mentions app.current_tenant, and both checkout
 * reset lists clear it. Same discipline as #3163's form-capture test.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bookingLookupValue, BOOKING_LOOKUP_SLUG_GUC } from '@/lib/db/booking-lookup-context';
import { normalizeBookingSlug, BOOKING_SLUG_RE } from '@/lib/booking/slug';
import { shapePublicBookingLink } from '@/lib/booking/service';

const ROOT = process.cwd();

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

describe('booking slug contract', () => {
  it('accepts URL-shaped slugs and normalises case/space', () => {
    expect(bookingLookupValue('  Intro-Call ')).toBe('intro-call');
    expect(normalizeBookingSlug('Demo_1')).toBeNull();
    expect(BOOKING_SLUG_RE.test('a-b-2')).toBe(true);
  });

  it('rejects empty, oversized and injection-shaped values before they reach a policy', () => {
    expect(() => bookingLookupValue('')).toThrow(/empty slug/);
    expect(() => bookingLookupValue('bad slug')).toThrow(/valid booking slug/);
    expect(() => bookingLookupValue('x'.repeat(65))).toThrow(/valid booking slug/);
    expect(() => bookingLookupValue("' OR 1=1 --")).toThrow(/valid booking slug/);
  });
});

describe('migration 0157', () => {
  const up = read('drizzle/migrations/0157_booking_links.sql');
  const down = read('drizzle/migrations/0157_booking_links.down.sql');

  it('forces RLS on both new tables', () => {
    expect(up).toMatch(/ALTER TABLE "booking_links" ENABLE ROW LEVEL SECURITY/);
    expect(up).toMatch(/ALTER TABLE "booking_links" FORCE ROW LEVEL SECURITY/);
    expect(up).toMatch(/ALTER TABLE "bookings" ENABLE ROW LEVEL SECURITY/);
    expect(up).toMatch(/ALTER TABLE "bookings" FORCE ROW LEVEL SECURITY/);
  });

  it('adds a SELECT-only public arm keyed on the lookup GUC, never on the tenant GUC', () => {
    const start = up.indexOf('CREATE POLICY "booking_links_public_slug_lookup"');
    expect(start).toBeGreaterThan(-1);
    const block = up.slice(start, up.indexOf(';', start) + 1);
    expect(block).toMatch(/FOR SELECT/);
    expect(block).toContain(`current_setting('${BOOKING_LOOKUP_SLUG_GUC}', true)`);
    expect(block).toMatch(/slug = NULLIF/);
    expect(block).toMatch(/is_active = true/);
    expect(block).toMatch(/deleted_at IS NULL/);
    expect(block).not.toMatch(/app\.current_tenant/);
    expect(block).not.toMatch(/FOR ALL|FOR INSERT|FOR UPDATE|FOR DELETE/);
  });

  it('carries the DB-level anti-double-booking unique index and the schema declares it', () => {
    expect(up).toContain('bookings_host_start_confirmed_unique');
    expect(up).toMatch(/CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "bookings_host_start_confirmed_unique"/);
    expect(up).toMatch(/WHERE "status" = 'confirmed' AND "deleted_at" IS NULL/);
    const schema = read('drizzle/schema/booking.ts');
    expect(schema).toContain("uniqueIndex('bookings_host_start_confirmed_unique')");
    expect(schema).toContain("uniqueIndex('booking_links_slug_unique_live')");
  });

  it('rolls back child table first and is idempotent', () => {
    expect(down.indexOf('DROP TABLE IF EXISTS "bookings"')).toBeLessThan(down.indexOf('DROP TABLE IF EXISTS "booking_links"'));
    expect(up).toMatch(/CREATE TABLE IF NOT EXISTS "booking_links"/);
    expect(up).toMatch(/CREATE TABLE IF NOT EXISTS "bookings"/);
  });
});

describe('pooled-checkout reset', () => {
  it.each(['lib/db/pool.ts', 'lib/db/request-connection.ts'])(
    '%s clears the booking lookup GUC',
    (file) => {
      expect(read(file)).toContain(`set_config('${BOOKING_LOOKUP_SLUG_GUC}', '', false)`);
    },
  );
});

describe('public projection', () => {
  it('exposes only guest-safe fields', () => {
    const view = shapePublicBookingLink(
      {
        id: 'link-1',
        tenantId: 'tenant-1',
        hostUserId: 'user-1',
        hostName: 'Ada',
        slug: 'intro',
        title: 'Intro call',
        description: null,
        durationMinutes: 30,
        bufferMinutes: 0,
        timezone: 'UTC',
        availability: { timezone: 'UTC', days: {} },
        isActive: true,
      },
      { name: 'Acme', logoUrl: null, primaryColor: '#000' },
    );
    expect(Object.keys(view).sort()).toEqual(
      ['availability', 'description', 'duration_minutes', 'host_name', 'seller', 'slug', 'timezone', 'title'].sort(),
    );
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain('tenant-1');
    expect(serialized).not.toContain('user-1');
    expect(serialized).not.toContain('link-1');
  });
});
