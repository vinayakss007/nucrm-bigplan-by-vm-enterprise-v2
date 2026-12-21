/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */

/**
 * Coerce an untyped raw-SQL timestamp into the `Date` a drizzle column needs
 * (#4887).
 *
 * `pg` normally parses `timestamptz` into a Date, but rows from
 * `db.execute(sql…)` are untyped at the TypeScript boundary, and a text-mode
 * result (or a test double) can hand back the serialized form. Drizzle's
 * timestamp mapper then calls `toISOString()` on a string and the caller dies
 * with "a.toISOString is not a function". Parse here, and refuse what is not a
 * timestamp instead of writing an invented instant.
 */
export function toTimestampDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  throw new TypeError(`Expected a timestamp, got ${String(value)}`);
}
