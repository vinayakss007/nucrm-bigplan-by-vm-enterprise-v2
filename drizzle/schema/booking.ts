/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Public booking pages (#4628).
 *
 * A tenant publishes `booking_links` (slug, duration, weekly availability) and a
 * visitor books one of the computed free slots. A booking is anchored on the
 * same `meetings` row the existing calendar sync already understands, and
 * `bookings` is the record of who booked what through which link.
 *
 * The partial unique index on (host_user_id, start_time) is the hard
 * anti-double-booking guarantee: it is enforced by Postgres, not by the
 * availability read that renders the page (two visitors can be looking at the
 * same slot at the same time).
 */
import { pgTable, text, uuid, integer, jsonb, timestamp, boolean, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './core';
import { contacts, meetings } from './crm';
import * as utils from './utils';

/** Weekly availability shape stored in `booking_links.availability`. */
export interface BookingAvailability {
  /** IANA timezone the windows are expressed in ("America/New_York"). */
  timezone: string;
  /** Per weekday windows, e.g. { mon: [{ start: '09:00', end: '17:00' }] }. */
  days: Record<string, { start: string; end: string }[]>;
}

export const bookingLinks = pgTable('booking_links', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  hostUserId: uuid('host_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /**
   * Snapshot of the host's display name. `users` is unreadable across identities
   * under RLS (only self / super-admin / auth lookup), so a public booking page
   * cannot join it to render "with Ada" — the name is captured when the link is
   * created instead.
   */
  hostName: text('host_name'),
  slug: text('slug').notNull(),
  title: text('title').notNull(),
  description: text('description'),
  durationMinutes: integer('duration_minutes').notNull().default(30),
  bufferMinutes: integer('buffer_minutes').notNull().default(0),
  timezone: text('timezone').notNull().default('UTC'),
  availability: jsonb('availability').$type<BookingAvailability>().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  ...utils.audit(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    hostIdx: index('idx_booking_links_host').on(table.tenantId, table.hostUserId),
    slugLiveUnique: uniqueIndex('booking_links_slug_unique_live')
      .on(table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
    activeIdx: utils.activeIdx(table),
  };
});

export const bookings = pgTable('bookings', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  bookingLinkId: uuid('booking_link_id').notNull().references(() => bookingLinks.id, { onDelete: 'cascade' }),
  hostUserId: uuid('host_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  meetingId: uuid('meeting_id').references(() => meetings.id, { onDelete: 'set null' }),
  guestName: text('guest_name').notNull(),
  guestEmail: text('guest_email').notNull(),
  guestPhone: text('guest_phone'),
  guestTimezone: text('guest_timezone').notNull().default('UTC'),
  notes: text('notes'),
  startTime: timestamp('start_time', { withTimezone: true }).notNull(),
  endTime: timestamp('end_time', { withTimezone: true }).notNull(),
  /** confirmed | cancelled */
  status: text('status').notNull().default('confirmed'),
  /** public_page | manual | api */
  source: text('source').notNull().default('public_page'),
  ...utils.audit(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    linkStartIdx: index('idx_bookings_link_start').on(table.bookingLinkId, table.startTime),
    hostStartIdx: index('idx_bookings_host_start').on(table.hostUserId, table.startTime),
    contactIdx: index('idx_bookings_contact').on(table.contactId),
    // The DB-level answer to "double booking is impossible": one confirmed live
    // booking per host per start instant, even if two requests race.
    hostStartConfirmedUnique: uniqueIndex('bookings_host_start_confirmed_unique')
      .on(table.hostUserId, table.startTime)
      .where(sql`${table.status} = 'confirmed' AND ${table.deletedAt} IS NULL`),
    activeIdx: utils.activeIdx(table),
  };
});

export type BookingLinkRow = typeof bookingLinks.$inferSelect;
export type BookingRow = typeof bookings.$inferSelect;
