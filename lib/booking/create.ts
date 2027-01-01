/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Book a slot from a public booking link (#4628).
 *
 * The write is one tenant transaction: the link is re-read (active?), the slot
 * is checked against the host's meetings and confirmed bookings, the contact is
 * matched by email (created once if absent), and the meeting/booking/activity/
 * follow-up task are inserted together. The final guarantee is not this check
 * but the partial unique index `bookings_host_start_confirmed_unique` in
 * migration 0157: two requests that pass the check at the same instant still
 * cannot both commit, and the loser gets a clean 409.
 *
 * Calendar push and confirmation email happen after commit and never undo the
 * booking: a failed sync is logged, a rejected email is logged.
 */
import { bookingLinks, bookings, meetings, contacts, activities, tasks, tenants, plans } from '@/drizzle/schema';
import { and, eq, isNull, lt, gt, sql } from 'drizzle-orm';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { syncMeetingToCalendar } from '@/lib/calendar-sync/service';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { logError } from '@/lib/errors-server';
import { sanitizeHTMLServer } from '@/lib/sanitize';
import {
  isValidTimeZone,
  isValidTimeWindow,
  localDateStr,
  localMinutesOfDay,
  minutesOfDay,
  resolveTimeZone,
  weekdayKey,
} from './availability';
import { findBookingLinkBySlug, type BookingLinkRowLike } from './service';
import { lockTenantRow } from '@/lib/db/tenant-lock';

export interface CreateBookingInput {
  guestName: string;
  guestEmail: string;
  guestPhone?: string | null;
  guestTimezone: string;
  notes?: string | null;
  startTime: Date;
}

export type CreateBookingResult =
  | {
      ok: true;
      bookingId: string;
      meetingId: string;
      start: Date;
      end: Date;
      title: string;
      tenantName: string;
      hostName: string | null;
    }
  | { ok: false; reason: 'not_found' | 'invalid_slot' | 'slot_taken' | 'contact_limit' };

/** How far ahead a public booking may claim a slot. */
const MAX_HORIZON_DAYS = 62;

/**
 * Is `start` exactly one of the slots the link's weekly window can produce?
 * Mirrors `computeAvailableSlots` (step = duration, slot must fit the window);
 * busy-collision is checked separately inside the transaction.
 */
export function isSlotWithinAvailability(link: BookingLinkRowLike, start: Date, now: Date = new Date()): boolean {
  if (start.getTime() < now.getTime()) return false;
  if (start.getTime() > now.getTime() + MAX_HORIZON_DAYS * 86_400_000) return false;
  const tz = resolveTimeZone(link.availability?.timezone, link.timezone);
  if (!isValidTimeZone(tz)) return false;
  const day = localDateStr(start, tz);
  const startMinutes = localMinutesOfDay(start, tz);
  const endMinutes = startMinutes + link.durationMinutes;
  return (link.availability.days?.[weekdayKey(day)] ?? []).some((window) => {
    if (!isValidTimeWindow(window)) return false;
    const windowStart = minutesOfDay(window.start);
    const windowEnd = minutesOfDay(window.end);
    return startMinutes >= windowStart
      && endMinutes <= windowEnd
      && (startMinutes - windowStart) % link.durationMinutes === 0;
  });
}

function dbErrorCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code ?? e?.cause?.code;
}

function formatInZone(date: Date, timeZone: string): string {
  const tz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: tz,
  }).format(date);
}

interface BookingCommitted {
  bookingId: string;
  meetingId: string;
  tenantName: string;
  title: string;
  hostName: string | null;
}

/** The transaction's answer when the plan's contact limit stops a new guest. */
const CONTACT_LIMIT = 'contact_limit' as const;

export async function createBooking(
  slug: string,
  input: CreateBookingInput,
  now: Date = new Date(),
): Promise<CreateBookingResult> {
  const link = await findBookingLinkBySlug(slug);
  if (!link) return { ok: false, reason: 'not_found' };
  if (!isSlotWithinAvailability(link, input.startTime, now)) return { ok: false, reason: 'invalid_slot' };

  const email = input.guestEmail.trim().toLowerCase();
  const guestName = input.guestName.trim();

  let committed: BookingCommitted | typeof CONTACT_LIMIT | null = null;
  try {
    committed = await withTenantContext(link.tenantId, NO_USER_SENTINEL, async (tx) => {
      await lockTenantRow(tx, link.tenantId);
      const [fresh] = await tx
        .select({
          id: bookingLinks.id,
          title: bookingLinks.title,
          durationMinutes: bookingLinks.durationMinutes,
          bufferMinutes: bookingLinks.bufferMinutes,
          hostUserId: bookingLinks.hostUserId,
          hostName: bookingLinks.hostName,
          isActive: bookingLinks.isActive,
        })
        .from(bookingLinks)
        .where(
          and(
            eq(bookingLinks.id, link.id),
            eq(bookingLinks.tenantId, link.tenantId),
            eq(bookingLinks.isActive, true),
            isNull(bookingLinks.deletedAt),
          ),
        )
        .limit(1);
      if (!fresh) return null;

      const start = input.startTime;
      const end = new Date(start.getTime() + fresh.durationMinutes * 60_000);
      const bufferMs = fresh.bufferMinutes * 60_000;
      const windowStart = new Date(start.getTime() - bufferMs);
      const windowEnd = new Date(end.getTime() + bufferMs);

      const [bookingClash] = await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(
          and(
            eq(bookings.tenantId, link.tenantId),
            eq(bookings.hostUserId, fresh.hostUserId),
            eq(bookings.status, 'confirmed'),
            isNull(bookings.deletedAt),
            lt(bookings.startTime, windowEnd),
            gt(bookings.endTime, windowStart),
          ),
        )
        .limit(1);
      if (bookingClash) return null;

      const [meetingClash] = await tx
        .select({ id: meetings.id })
        .from(meetings)
        .where(
          and(
            eq(meetings.tenantId, link.tenantId),
            eq(meetings.userId, fresh.hostUserId),
            isNull(meetings.deletedAt),
            sql`${meetings.status} <> 'cancelled'`,
            sql`${meetings.startTime} < ${windowEnd}`,
            sql`coalesce(${meetings.endTime}, ${meetings.startTime} + interval '30 minutes') > ${windowStart}`,
          ),
        )
        .limit(1);
      if (meetingClash) return null;

      const [existingContact] = await tx
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            eq(contacts.tenantId, link.tenantId),
            isNull(contacts.deletedAt),
            sql`lower(${contacts.email}) = ${email}`,
          ),
        )
        .limit(1);

      let contactId = existingContact?.id;
      // finder4 #6: a new guest is a new contact, so the plan's contact limit
      // applies, decided here under the tenant row lock taken above.
      // Same switch as limitsEnforce() in lib/usage/middleware.ts, read directly so
      // this public path does not import the usage tracker and its notifications.
      if (!contactId && process.env['USAGE_LIMITS'] === 'on') {
        const [usage] = await tx
          .select({ current: tenants.currentContacts, max: plans.maxContacts })
          .from(tenants)
          .innerJoin(plans, eq(plans.id, tenants.planId))
          .where(eq(tenants.id, link.tenantId))
          .limit(1);
        const max = usage?.max == null ? null : Number(usage.max);
        if (max != null && Number.isFinite(max) && max >= 0 && Number(usage?.current ?? 0) + 1 > max) {
          return CONTACT_LIMIT;
        }
      }
      if (!contactId) {
        const [nameFirst, ...nameRest] = guestName.split(/\s+/);
        const [created] = await tx
          .insert(contacts)
          .values({
            tenantId: link.tenantId,
            firstName: nameFirst || 'Guest',
            lastName: nameRest.join(' '),
            email,
            phone: input.guestPhone?.trim() || null,
            assignedTo: fresh.hostUserId,
            leadSource: 'booking',
            lifecycleStage: 'lead',
          })
          .returning({ id: contacts.id });
        contactId = created!.id;
        // #3409: whoever inserts a contact owns the counter. Part of the same
        // transaction, so a rollback (e.g. the unique-index race below) cannot
        // leave the workspace count ahead of its rows.
        await tx
          .update(tenants)
          .set({ currentContacts: sql`COALESCE(${tenants.currentContacts}, 0) + 1` })
          .where(eq(tenants.id, link.tenantId));
      }

      const [meeting] = await tx
        .insert(meetings)
        .values({
          tenantId: link.tenantId,
          userId: fresh.hostUserId,
          contactId,
          title: `${fresh.title} with ${guestName}`,
          description: input.notes?.trim() || null,
          startTime: start,
          endTime: end,
          status: 'scheduled',
        })
        .returning({ id: meetings.id });

      const [booking] = await tx
        .insert(bookings)
        .values({
          tenantId: link.tenantId,
          bookingLinkId: fresh.id,
          hostUserId: fresh.hostUserId,
          contactId,
          meetingId: meeting!.id,
          guestName,
          guestEmail: email,
          guestPhone: input.guestPhone?.trim() || null,
          guestTimezone: isValidTimeZone(input.guestTimezone) ? input.guestTimezone : 'UTC',
          notes: input.notes?.trim() || null,
          startTime: start,
          endTime: end,
          status: 'confirmed',
          source: 'public_page',
        })
        .returning({ id: bookings.id });

      await tx.insert(activities).values({
        tenantId: link.tenantId,
        contactId,
        entityType: 'contact',
        entityId: contactId,
        eventType: 'booking_created',
        action: 'book',
        description: `Booked "${fresh.title}" for ${start.toISOString()}`,
        metadata: { booking_id: booking!.id, meeting_id: meeting!.id, booking_link_id: fresh.id },
      });

      await tx.insert(tasks).values({
        tenantId: link.tenantId,
        title: `Follow up with ${guestName} after booking`,
        description: `Booked through "${fresh.title}". Guest: ${email}`,
        assignedTo: fresh.hostUserId,
        contactId,
        dueDate: start,
        priority: 'medium',
        status: 'pending',
      });

      const [tenant] = await tx
        .select({ name: tenants.name })
        .from(tenants)
        .where(and(eq(tenants.id, link.tenantId), isNull(tenants.deletedAt)))
        .limit(1);

      return {
        bookingId: booking!.id,
        meetingId: meeting!.id,
        tenantName: tenant?.name ?? 'Booking',
        title: fresh.title,
        hostName: fresh.hostName,
      };
    });
  } catch (err) {
    if (dbErrorCode(err) === '23505') return { ok: false, reason: 'slot_taken' };
    throw err;
  }

  // A null from the transaction is either a vanished link or a losing race on
  // the pre-check; the unique index is the final word, so answer "taken".
  if (committed === CONTACT_LIMIT) return { ok: false, reason: 'contact_limit' };
  if (!committed) return { ok: false, reason: 'slot_taken' };

  try {
    await syncMeetingToCalendar(link.tenantId, committed.meetingId);
  } catch (err) {
    void logError({ error: err, context: 'booking calendar push', tenantId: link.tenantId, level: 'warning' });
  }

  await sendConfirmation(committed, input, link.tenantId);

  return {
    ok: true,
    bookingId: committed.bookingId,
    meetingId: committed.meetingId,
    start: input.startTime,
    end: new Date(input.startTime.getTime() + link.durationMinutes * 60_000),
    title: committed.title,
    tenantName: committed.tenantName,
    hostName: committed.hostName,
  };
}

/** Guest confirmation. Never throws; a rejected send is logged, not fatal. */
async function sendConfirmation(committed: BookingCommitted, input: CreateBookingInput, tenantId: string): Promise<void> {
  try {
    const when = formatInZone(input.startTime, input.guestTimezone);
    const safeName = sanitizeHTMLServer(input.guestName);
    const safeTitle = sanitizeHTMLServer(committed.title);
    const safeTenant = sanitizeHTMLServer(committed.tenantName);
    const safeWhen = sanitizeHTMLServer(when);
    const result = await sendEmail({
      to: input.guestEmail.trim().toLowerCase(), tenantId: tenantId,
      subject: `Booking confirmed: ${committed.title}`,
      html: renderEmailLayout({ title: `Booking confirmed: ${committed.title}`, bodyHtml: `
        <p>Hi ${safeName},</p>
        <p>Your booking with <strong>${safeTenant}</strong> is confirmed.</p>
        <p><strong>${safeTitle}</strong><br/>${safeWhen}</p>
        ${committed.hostName ? `<p>Host: ${sanitizeHTMLServer(committed.hostName)}</p>` : ''}
        <p style="color:#6b7280;font-size:13px;margin-top:24px">If you need to change this booking, reply to this email and the team will help.</p>
      ` }),
      text: `Your booking "${committed.title}" with ${committed.tenantName} is confirmed for ${when}.`,
    });
    if (!result.success) {
      void logError({
        error: new Error(`Booking confirmation rejected: ${result.error ?? 'provider failure'}`),
        context: 'booking confirmation email',
        tenantId,
        level: 'warning',
      });
    }
  } catch (err) {
    void logError({ error: err, context: 'booking confirmation email', tenantId, level: 'warning' });
  }
}
