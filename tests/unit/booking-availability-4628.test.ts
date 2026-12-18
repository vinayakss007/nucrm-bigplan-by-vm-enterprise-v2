/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4628 — pure availability math for public booking pages.
 *
 * These pin the deterministic parts: which instants a weekly window produces,
 * how busy intervals and buffers remove them, and that wall-clock conversion
 * is correct on both sides of a DST transition.
 */
import { describe, it, expect } from 'vitest';
import {
  computeAvailableSlots,
  getTimeZoneOffsetMs,
  isValidTimeWindow,
  isValidTimeZone,
  localDateStr,
  localMinutesOfDay,
  parseDateParam,
  resolveTimeZone,
  weekdayKey,
  zonedTimeToUtc,
  type WeeklyAvailability,
} from '@/lib/booking/availability';

const utcWeek = (days: Record<string, { start: string; end: string }[]>): WeeklyAvailability => ({
  timezone: 'UTC',
  days,
});

describe('timezone conversion', () => {
  it('converts winter wall time in New York (EST, UTC-5)', () => {
    expect(zonedTimeToUtc('2026-01-05', '09:00', 'America/New_York').toISOString()).toBe('2026-01-05T14:00:00.000Z');
  });

  it('converts summer wall time in New York (EDT, UTC-4)', () => {
    expect(zonedTimeToUtc('2026-07-06', '09:00', 'America/New_York').toISOString()).toBe('2026-07-06T13:00:00.000Z');
  });

  it('resolves the DST spring-forward date to the post-transition offset', () => {
    // 2026-03-08: clocks jump 02:00 → 03:00. 09:00 is EDT (UTC-4).
    expect(zonedTimeToUtc('2026-03-08', '09:00', 'America/New_York').toISOString()).toBe('2026-03-08T13:00:00.000Z');
  });

  it('reports the offset it converted with', () => {
    const winter = Date.UTC(2026, 0, 5, 14, 0);
    const summer = Date.UTC(2026, 6, 6, 13, 0);
    expect(getTimeZoneOffsetMs(winter, 'America/New_York')).toBe(-5 * 3_600_000);
    expect(getTimeZoneOffsetMs(summer, 'America/New_York')).toBe(-4 * 3_600_000);
  });

  it('validates timezones and date params', () => {
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('Not/AZone')).toBe(false);
    expect(parseDateParam('2026-02-30')).toBeNull();
    expect(parseDateParam('2026-02-28')).toBe('2026-02-28');
    expect(parseDateParam('nope')).toBeNull();
  });

  it('prefers the window timezone over the display fallback, and UTC over garbage', () => {
    expect(resolveTimeZone('America/New_York', 'Europe/London')).toBe('America/New_York');
    expect(resolveTimeZone('Not/AZone', 'Europe/London')).toBe('Europe/London');
    expect(resolveTimeZone(undefined, null, '')).toBe('UTC');
  });

  it('derives local date, minutes and weekday from an instant', () => {
    const instant = new Date('2026-01-05T14:00:00.000Z'); // Monday, 09:00 New York
    expect(localDateStr(instant, 'America/New_York')).toBe('2026-01-05');
    expect(localMinutesOfDay(instant, 'America/New_York')).toBe(540);
    expect(weekdayKey('2026-01-05')).toBe('mon');
  });

  it('validates HH:MM windows', () => {
    expect(isValidTimeWindow({ start: '09:00', end: '17:00' })).toBe(true);
    expect(isValidTimeWindow({ start: '17:00', end: '09:00' })).toBe(false);
    expect(isValidTimeWindow({ start: '9:00', end: '17:00' })).toBe(false);
  });
});

describe('computeAvailableSlots', () => {
  const from = new Date('2026-01-05T00:00:00Z');
  const to = new Date('2026-01-06T00:00:00Z');
  const now = new Date('2026-01-01T00:00:00Z');

  it('walks a Monday window in duration steps', () => {
    const slots = computeAvailableSlots({
      availability: utcWeek({ mon: [{ start: '09:00', end: '10:30' }] }),
      durationMinutes: 30,
      from,
      to,
      now,
    });
    expect(slots.map((s) => s.start.toISOString())).toEqual([
      '2026-01-05T09:00:00.000Z',
      '2026-01-05T09:30:00.000Z',
      '2026-01-05T10:00:00.000Z',
    ]);
  });

  it('excludes overlapping busy intervals', () => {
    const slots = computeAvailableSlots({
      availability: utcWeek({ mon: [{ start: '09:00', end: '10:30' }] }),
      durationMinutes: 30,
      from,
      to,
      now,
      busy: [{ start: new Date('2026-01-05T09:30:00Z'), end: new Date('2026-01-05T10:00:00Z') }],
    });
    expect(slots.map((s) => s.start.toISOString())).toEqual([
      '2026-01-05T09:00:00.000Z',
      '2026-01-05T10:00:00.000Z',
    ]);
  });

  it('expands busy intervals by the buffer', () => {
    const slots = computeAvailableSlots({
      availability: utcWeek({ mon: [{ start: '09:00', end: '10:30' }] }),
      durationMinutes: 30,
      bufferMinutes: 30,
      from,
      to,
      now,
      busy: [{ start: new Date('2026-01-05T09:30:00Z'), end: new Date('2026-01-05T10:00:00Z') }],
    });
    expect(slots).toEqual([]);
  });

  it('drops past slots', () => {
    const slots = computeAvailableSlots({
      availability: utcWeek({ mon: [{ start: '09:00', end: '10:30' }] }),
      durationMinutes: 30,
      from,
      to,
      now: new Date('2026-01-05T09:45:00Z'),
    });
    expect(slots.map((s) => s.start.toISOString())).toEqual(['2026-01-05T10:00:00.000Z']);
  });

  it('returns nothing for an invalid timezone or empty window', () => {
    expect(
      computeAvailableSlots({
        availability: { timezone: 'Not/AZone', days: { mon: [{ start: '09:00', end: '17:00' }] } },
        durationMinutes: 30,
        from,
        to,
        now,
      }),
    ).toEqual([]);
    expect(computeAvailableSlots({ availability: utcWeek({}), durationMinutes: 30, from, to, now })).toEqual([]);
  });

  it('caps the result set', () => {
    const slots = computeAvailableSlots({
      availability: utcWeek({ mon: [{ start: '00:00', end: '24:00' }] }),
      durationMinutes: 5,
      from,
      to,
      now,
      maxSlots: 7,
    });
    // 24:00 is not a valid HH:MM window, so this window is ignored entirely.
    expect(slots).toEqual([]);
    const capped = computeAvailableSlots({
      availability: utcWeek({ mon: [{ start: '00:00', end: '23:00' }] }),
      durationMinutes: 5,
      from,
      to,
      now,
      maxSlots: 7,
    });
    expect(capped).toHaveLength(7);
  });
});
