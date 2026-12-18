/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Deterministic availability math for public booking pages (#4628).
 *
 * Pure functions only: no database, no network, no AI. The service layer
 * supplies the busy intervals (connected-calendar events, meetings, confirmed
 * bookings) and these helpers turn the link's weekly window into concrete UTC
 * slot instants.
 *
 * Timezone handling uses `Intl` because the repo has no timezone library. The
 * one subtle operation is wall-clock → UTC: a local "09:00 on 2026-03-08" is
 * ambiguous around DST transitions, so the offset is measured at the naive
 * instant and then re-measured at the candidate instant, which resolves the
 * transition the same way the browser does.
 */

export interface TimeWindow {
  /** "HH:MM" 24-hour local time. */
  start: string;
  /** "HH:MM" 24-hour local time, exclusive. */
  end: string;
}

export interface WeeklyAvailability {
  /** IANA timezone the windows are expressed in. */
  timezone: string;
  /** Per weekday windows, keyed sun..sat. Missing key = closed. */
  days: Record<string, TimeWindow[]>;
}

export interface BusyInterval {
  start: Date;
  end: Date;
}

export interface Slot {
  start: Date;
  end: Date;
}

export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function isValidTimeWindow(window: TimeWindow): boolean {
  if (!window || !HHMM_RE.test(window.start) || !HHMM_RE.test(window.end)) return false;
  return minutesOfDay(window.end) > minutesOfDay(window.start);
}

/**
 * First valid IANA timezone among the candidates, or UTC. The weekly window's
 * own timezone is the source of truth for slot math; the link's display
 * timezone is only a fallback, so offering and accepting a slot cannot use two
 * different interpretations of the same window.
 */
export function resolveTimeZone(...candidates: (string | null | undefined)[]): string {
  for (const candidate of candidates) {
    if (candidate && isValidTimeZone(candidate)) return candidate;
  }
  return 'UTC';
}

export function minutesOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function hhmm(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

/** Offset of `timeZone` at `timestamp`, in ms (local wall clock − UTC). */
export function getTimeZoneOffsetMs(timestamp: number, timeZone: string): number {
  const parts = formatterFor(timeZone).formatToParts(new Date(timestamp));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(timestamp / 1000) * 1000;
}

/** Convert a wall-clock date/time in `timeZone` to the UTC instant it names. */
export function zonedTimeToUtc(dateStr: string, timeStr: string, timeZone: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const naive = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0);
  const firstOffset = getTimeZoneOffsetMs(naive, timeZone);
  let ts = naive - firstOffset;
  const secondOffset = getTimeZoneOffsetMs(ts, timeZone);
  if (secondOffset !== firstOffset) ts = naive - secondOffset;
  return new Date(ts);
}

/** The calendar date (`YYYY-MM-DD`) `instant` falls on in `timeZone`. */
export function localDateStr(instant: Date, timeZone: string): string {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Minutes since local midnight for `instant` in `timeZone`. */
export function localMinutesOfDay(instant: Date, timeZone: string): number {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

/** Weekday key (sun..sat) for a `YYYY-MM-DD` string. */
export function weekdayKey(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return WEEKDAY_KEYS[new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay()] ?? 'sun';
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const next = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

export function parseDateParam(value: string | null | undefined): string | null {
  if (!value || !DATE_RE.test(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  const probe = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() + 1 !== m || probe.getUTCDate() !== d) return null;
  return value;
}

function overlaps(start: Date, end: Date, busy: BusyInterval[], bufferMinutes: number): boolean {
  const bufferMs = bufferMinutes * 60_000;
  return busy.some((b) => start.getTime() < b.end.getTime() + bufferMs && end.getTime() > b.start.getTime() - bufferMs);
}

export interface ComputeSlotsInput {
  availability: WeeklyAvailability;
  durationMinutes: number;
  bufferMinutes?: number;
  /** Only slots starting at/after this instant are offered. */
  from: Date;
  /** Only slots ending at/before this instant are offered. */
  to: Date;
  now?: Date;
  busy?: BusyInterval[];
  /** Granularity of candidate starts inside a window; defaults to the duration. */
  stepMinutes?: number;
  maxSlots?: number;
}

/**
 * Enumerate bookable slots: every `stepMinutes` start inside a weekly window,
 * minus past instants, minus anything overlapping a busy interval (expanded by
 * the link's buffer), capped so a 31-day range cannot return unbounded rows.
 */
export function computeAvailableSlots(input: ComputeSlotsInput): Slot[] {
  const {
    availability,
    durationMinutes,
    bufferMinutes = 0,
    from,
    to,
    now = new Date(),
    busy = [],
    stepMinutes = durationMinutes,
    maxSlots = 200,
  } = input;

  if (!isValidTimeZone(availability.timezone) || durationMinutes <= 0 || stepMinutes <= 0) return [];

  const slots: Slot[] = [];
  const seen = new Set<number>();
  const firstDay = localDateStr(from, availability.timezone);
  const lastDay = localDateStr(to, availability.timezone);
  const durationMs = durationMinutes * 60_000;

  for (let day = firstDay, guard = 0; day <= lastDay && guard < 62; day = addDays(day, 1), guard++) {
    const windows = availability.days?.[weekdayKey(day)] ?? [];
    for (const window of windows) {
      if (!isValidTimeWindow(window)) continue;
      const windowStart = minutesOfDay(window.start);
      const windowEnd = minutesOfDay(window.end);
      for (let start = windowStart; start + durationMinutes <= windowEnd; start += stepMinutes) {
        const slotStart = zonedTimeToUtc(day, hhmm(start), availability.timezone);
        const slotEnd = new Date(slotStart.getTime() + durationMs);
        if (slotStart.getTime() < from.getTime() || slotEnd.getTime() > to.getTime()) continue;
        if (slotStart.getTime() < now.getTime()) continue;
        if (seen.has(slotStart.getTime())) continue;
        if (overlaps(slotStart, slotEnd, busy, bufferMinutes)) continue;
        seen.add(slotStart.getTime());
        slots.push({ start: slotStart, end: slotEnd });
        if (slots.length >= maxSlots) return slots.sort((a, b) => a.start.getTime() - b.start.getTime());
      }
    }
  }

  return slots.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Whether [start,end) overlaps any busy interval, buffer included. */
export function overlapsBusy(start: Date, end: Date, busy: BusyInterval[], bufferMinutes = 0): boolean {
  return overlaps(start, end, busy, bufferMinutes);
}
