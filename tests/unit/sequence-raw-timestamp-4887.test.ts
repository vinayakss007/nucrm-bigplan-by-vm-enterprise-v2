/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4887 — a raw-SQL timestamp reaches a Date column as a Date.
 *
 * `dueEnrollmentsSql` returns untyped rows, and the sweep cast `next_step_at`
 * straight to `Date`. When the value arrived in its text form, the step-log
 * claim passed it to drizzle's timestamp mapper, which calls `toISOString()`
 * on it: `TypeError: a.toISOString is not a function` killed the enrollment.
 */
import { describe, it, expect } from 'vitest';
import { toTimestampDate } from '@/lib/cron/raw-timestamp';

const INSTANT = '2026-12-21T07:59:58.000Z';

describe('#4887 raw-SQL timestamps are coerced before a Date column sees them', () => {
  it('passes a Date through untouched, which is what pg returns for timestamptz', () => {
    const date = new Date(INSTANT);
    expect(toTimestampDate(date)).toBe(date);
  });

  it('parses the serialized form instead of letting toISOString throw', () => {
    expect(toTimestampDate(INSTANT).toISOString()).toBe(INSTANT);
  });

  it('parses an epoch number', () => {
    expect(toTimestampDate(Date.parse(INSTANT)).toISOString()).toBe(INSTANT);
  });

  it('refuses a value that is not a timestamp instead of inventing an instant', () => {
    expect(() => toTimestampDate('not-a-date')).toThrow(/Expected a timestamp.*not-a-date/);
    expect(() => toTimestampDate(null)).toThrow(/Expected a timestamp/);
    expect(() => toTimestampDate(undefined)).toThrow(/Expected a timestamp/);
  });
});
