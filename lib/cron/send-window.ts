/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Sequence send windows (#4759).
 *
 * A window is stored on `sequences.metadata.send_window`:
 * `{ start_hour, end_hour, days }` in UTC (0 = Sunday). A step due outside the
 * window is deferred to the next opening, not failed, so a sequence set to
 * business hours does not burn its retries overnight.
 */
export interface SendWindow {
  start_hour: number;
  end_hour: number;
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

/** Read and validate `metadata.send_window`; null when absent or malformed. */
export function readSendWindow(metadata: unknown): SendWindow | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const raw = (metadata as Record<string, unknown>)['send_window'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const record = raw as Record<string, unknown>;
  const start = Number(record['start_hour']);
  const end = Number(record['end_hour']);
  const validHour = (hour: number) => Number.isInteger(hour) && hour >= 0 && hour <= 23;
  if (!validHour(start) || !validHour(end) || start === end) return null;

  const days = Array.isArray(record['days'])
    ? [...new Set(record['days'].map(Number).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))]
    : ALL_DAYS;
  if (days.length === 0) return null;

  return { start_hour: start, end_hour: end, days };
}

/** True when `date` falls inside the window (UTC, hour precision). */
export function isWithinSendWindow(date: Date, window: SendWindow): boolean {
  if (!window.days.includes(date.getUTCDay())) return false;
  const hour = date.getUTCHours();
  return window.start_hour < window.end_hour
    ? hour >= window.start_hour && hour < window.end_hour
    // Overnight window, e.g. 22 → 6.
    : hour >= window.start_hour || hour < window.end_hour;
}

/** The next opening at or after `date` (returns `date` unchanged if none in 8 days). */
export function nextSendWindowStart(date: Date, window: SendWindow): Date {
  const cursor = new Date(date);
  cursor.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 8 * 24; i++) {
    if (isWithinSendWindow(cursor, window)) return cursor;
    cursor.setUTCHours(cursor.getUTCHours() + 1);
  }
  return new Date(date);
}
