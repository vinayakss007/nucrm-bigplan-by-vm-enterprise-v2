/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Public booking service (#4628).
 *
 * Resolution order is the security property of this module: the slug is the
 * ONLY thing a public request supplies, it is resolved through the narrow
 * lookup context (one active link), and every later query runs in
 * `withTenantContext(link.tenantId, …)` where the tenant comes from that row,
 * never from the request.
 *
 * Availability reuses the existing calendar-sync provider code: connected
 * Google/Outlook events are read with `getProvider(...).listEvents(...)` and the
 * same `integrations.config` token set the sync engine stores. Slots are then a
 * pure function of the weekly window minus those events, meetings and confirmed
 * bookings (lib/booking/availability.ts) — deterministic, no AI.
 */
import { bookingLinks, bookings, meetings, integrations, tenants } from '@/drizzle/schema';
import { and, eq, isNull, lt, gt, ne, inArray, sql } from 'drizzle-orm';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { withBookingLookupContext } from '@/lib/db/booking-lookup-context';
import { BOOKING_SLUG_RE } from './slug';
import { isTenantServingPublicForms } from '@/lib/forms/public-tenant-status';
import { getProvider, saveIntegrationConfig } from '@/lib/calendar-sync/service';
import { logError } from '@/lib/errors-server';
import {
  computeAvailableSlots,
  localDateStr,
  addDays,
  parseDateParam,
  resolveTimeZone,
  zonedTimeToUtc,
  type BusyInterval,
  type Slot,
  type WeeklyAvailability,
} from './availability';

export interface BookingLinkRowLike {
  id: string;
  tenantId: string;
  hostUserId: string;
  hostName: string | null;
  slug: string;
  title: string;
  description: string | null;
  durationMinutes: number;
  bufferMinutes: number;
  timezone: string;
  availability: WeeklyAvailability;
  isActive: boolean;
}

export interface PublicBookingLink {
  slug: string;
  title: string;
  description: string | null;
  duration_minutes: number;
  timezone: string;
  availability: WeeklyAvailability;
  host_name: string | null;
  seller: { name: string; logo: string | null; primary_color: string };
}

/** Default and maximum bookable horizon, so a public read stays bounded. */
export const DEFAULT_RANGE_DAYS = 14;
export const MAX_RANGE_DAYS = 31;

/**
 * Resolve a slug to its one active, live link. Returns null for anything that
 * cannot be a link slug instead of throwing, so an anonymous probe gets the same
 * clean 404 for "malformed" and "does not exist".
 */
export async function findBookingLinkBySlug(slug: string): Promise<BookingLinkRowLike | null> {
  const value = (slug ?? '').trim().toLowerCase();
  if (!BOOKING_SLUG_RE.test(value)) return null;
  const row = await withBookingLookupContext(value, (tx) =>
    tx
      .select({
        id: bookingLinks.id,
        tenantId: bookingLinks.tenantId,
        hostUserId: bookingLinks.hostUserId,
        hostName: bookingLinks.hostName,
        slug: bookingLinks.slug,
        title: bookingLinks.title,
        description: bookingLinks.description,
        durationMinutes: bookingLinks.durationMinutes,
        bufferMinutes: bookingLinks.bufferMinutes,
        timezone: bookingLinks.timezone,
        availability: bookingLinks.availability,
        isActive: bookingLinks.isActive,
      })
      .from(bookingLinks)
      .where(and(eq(bookingLinks.slug, value), eq(bookingLinks.isActive, true), isNull(bookingLinks.deletedAt)))
      .limit(1),
  );
  const link = (row[0] as BookingLinkRowLike | undefined) ?? null;
  if (!link) return null;
  // finder4 #6: a suspended, cancelled, deleted or trial-expired workspace takes
  // no bookings, under the same rule as its public forms (#5357, #5374). Answered
  // as "not found", so a probe cannot tell a paused workspace from no link.
  const [tenant] = await withTenantContext(link.tenantId, NO_USER_SENTINEL, (tx) =>
    tx
      .select({ status: tenants.status, trialEndsAt: tenants.trialEndsAt, deletedAt: tenants.deletedAt })
      .from(tenants)
      .where(eq(tenants.id, link.tenantId))
      .limit(1),
  );
  if (!tenant || !isTenantServingPublicForms(tenant)) return null;
  return link;
}

/** Public projection of a link: no ids, no tenant, no host user id. */
export async function getPublicBookingLink(slug: string): Promise<PublicBookingLink | null> {
  const link = await findBookingLinkBySlug(slug);
  if (!link) return null;
  return publicViewOf(link);
}

/** The public view of an already-resolved link (one tenant read for branding). */
async function publicViewOf(link: BookingLinkRowLike): Promise<PublicBookingLink> {
  const [tenant] = await withTenantContext(link.tenantId, NO_USER_SENTINEL, (tx) =>
    tx
      .select({ name: tenants.name, logoUrl: tenants.logoUrl, primaryColor: tenants.primaryColor })
      .from(tenants)
      .where(and(eq(tenants.id, link.tenantId), isNull(tenants.deletedAt)))
      .limit(1),
  );
  return shapePublicBookingLink(link, tenant ?? null);
}

/**
 * The exact field set a guest may see. Exported and pure so a test can pin it:
 * no link id, no host user id, no tenant id, no availability internals beyond
 * the weekly window the page needs to render.
 */
export function shapePublicBookingLink(
  link: BookingLinkRowLike,
  tenant: { name: string | null; logoUrl: string | null; primaryColor: string | null } | null,
): PublicBookingLink {
  return {
    slug: link.slug,
    title: link.title,
    description: link.description,
    duration_minutes: link.durationMinutes,
    timezone: link.timezone,
    availability: link.availability,
    host_name: link.hostName,
    seller: {
      name: tenant?.name ?? 'Booking',
      logo: tenant?.logoUrl ?? null,
      primary_color: tenant?.primaryColor ?? '#7c3aed',
    },
  };
}

/**
 * Connected-calendar busy intervals for one host.
 *
 * Reuses the provider implementations and the `integrations.config` token
 * shape the sync engine writes. The config read is one tenant transaction (the
 * same query `getIntegrationConfig` runs, inlined here because calling it twice
 * to discover the provider would cost two extra transactions on a public
 * endpoint); everything provider-specific is the existing code.
 */
async function listHostCalendarBusy(tenantId: string, hostUserId: string, from: Date, to: Date): Promise<BusyInterval[]> {
  try {
    const [integration] = await withTenantContext(tenantId, hostUserId || NO_USER_SENTINEL, (tx) =>
      tx
        .select()
        .from(integrations)
        .where(
          and(
            eq(integrations.tenantId, tenantId),
            inArray(integrations.type, ['google', 'outlook']),
            eq(integrations.isActive, true),
            isNull(integrations.deletedAt),
          ),
        )
        .limit(1),
    );
    if (!integration) return [];

    const providerType = integration.type as 'google' | 'outlook';
    const config = integration.config as Record<string, unknown>;
    let accessToken = config.accessToken as string;
    if (!accessToken) return [];

    if (config.expiresAt && new Date(config.expiresAt as string) < new Date() && config.refreshToken) {
      const tokens = await getProvider(providerType).refreshToken(config.refreshToken as string);
      accessToken = tokens.accessToken;
      await saveIntegrationConfig(tenantId, hostUserId, providerType, tokens, config.calendarId as string);
    }

    const events = await getProvider(providerType).listEvents(accessToken, from, to);
    return events.map((event) => ({
      start: event.startTime,
      end: event.endTime ?? new Date(event.startTime.getTime() + 30 * 60_000),
    }));
  } catch (err) {
    // A broken integration must not take the booking page down with it: the
    // window is still bookable, just without external-calendar awareness.
    void logError({ error: err, context: 'booking availability calendar read', tenantId, level: 'warning' });
    return [];
  }
}

/** Meetings and confirmed bookings already on the host's calendar in range. */
async function listHostInternalBusy(tenantId: string, hostUserId: string, from: Date, to: Date): Promise<BusyInterval[]> {
  return withTenantContext(tenantId, NO_USER_SENTINEL, async (tx) => {
    const meetingRows = await tx
      .select({ start: meetings.startTime, end: meetings.endTime })
      .from(meetings)
      .where(
        and(
          eq(meetings.tenantId, tenantId),
          eq(meetings.userId, hostUserId),
          isNull(meetings.deletedAt),
          ne(meetings.status, 'cancelled'),
          lt(meetings.startTime, to),
          sql`coalesce(${meetings.endTime}, ${meetings.startTime} + interval '30 minutes') > ${from}`,
        ),
      );
    const bookingRows = await tx
      .select({ start: bookings.startTime, end: bookings.endTime })
      .from(bookings)
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          eq(bookings.hostUserId, hostUserId),
          eq(bookings.status, 'confirmed'),
          isNull(bookings.deletedAt),
          lt(bookings.startTime, to),
          gt(bookings.endTime, from),
        ),
      );
    return [
      ...meetingRows.map((m) => ({ start: m.start, end: m.end ?? new Date(m.start.getTime() + 30 * 60_000) })),
      ...bookingRows.map((b) => ({ start: b.start, end: b.end })),
    ];
  });
}

export interface AvailabilityResult {
  link: PublicBookingLink;
  slots: Slot[];
  range: { from: string; to: string };
}

/**
 * Free slots for a link over a bounded range. `from`/`to` are calendar dates in
 * the link's timezone; an absent/malformed range falls back to the next two
 * weeks, and anything longer than 31 days is clamped.
 */
export async function getAvailability(
  slug: string,
  range: { from?: string | null; to?: string | null },
  now: Date = new Date(),
): Promise<AvailabilityResult | null> {
  const link = await findBookingLinkBySlug(slug);
  if (!link) return null;

  const tz = resolveTimeZone(link.availability?.timezone, link.timezone);
  const fromDate = parseDateParam(range.from) ?? localDateStr(now, tz);
  let toDate = parseDateParam(range.to) ?? addDays(fromDate, DEFAULT_RANGE_DAYS);
  const hardMax = addDays(fromDate, MAX_RANGE_DAYS);
  if (toDate > hardMax) toDate = hardMax;
  if (toDate < fromDate) toDate = fromDate;

  // Exact local-day boundaries in the link's timezone: UTC midnight is the
  // wrong instant for every timezone that is not UTC, and would silently drop
  // (or add) the first hours of the first day.
  const rangeStart = zonedTimeToUtc(fromDate, '00:00', tz);
  const rangeEnd = zonedTimeToUtc(addDays(toDate, 1), '00:00', tz);
  const busyFrom = new Date(rangeStart.getTime() - 2 * 86_400_000);
  const busyTo = new Date(rangeEnd.getTime() + 2 * 86_400_000);

  const [calendarBusy, internalBusy] = await Promise.all([
    listHostCalendarBusy(link.tenantId, link.hostUserId, busyFrom, busyTo),
    listHostInternalBusy(link.tenantId, link.hostUserId, busyFrom, busyTo),
  ]);

  const slots = computeAvailableSlots({
    availability: link.availability,
    durationMinutes: link.durationMinutes,
    bufferMinutes: link.bufferMinutes,
    from: rangeStart,
    to: rangeEnd,
    now,
    busy: [...calendarBusy, ...internalBusy],
  });

  const publicLink = await publicViewOf(link);
  return { link: publicLink, slots, range: { from: fromDate, to: toDate } };
}

/** Re-exported so route handlers and tests share one slug contract. */
export { BOOKING_SLUG_RE };
