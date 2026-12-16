/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Five-field cron matching for scheduled workflows (#4754).
 *
 * `workflows.trigger_type = 'schedule'` was storable but nothing ever ran it.
 * The runner sweeps every five minutes, so it needs to answer "did this
 * expression fire since the last tick, and when exactly?" without a new
 * dependency: `cron-parser` exists only transitively (bullmq), and importing a
 * package the manifest does not declare is the phantom-dependency class this
 * repo guards against.
 *
 * Supported: `*`, `a`, `a-b`, `a-b/n`, `a/n`, comma lists, and the common
 * `@hourly/@daily/@weekly/@monthly` aliases. All times are UTC (the servers
 * and the cron schedulers are UTC). Names (MON, JAN) are not supported.
 */

const ALIASES: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
};

const MAX_MINUTES_SCANNED = 24 * 60;

function matchPart(part: string, value: number, min: number, max: number): boolean {
  if (!part) return false;
  const [rangePart = '', stepPart] = part.split('/');
  if (stepPart !== undefined && (!/^\d+$/.test(stepPart) || Number(stepPart) < 1)) return false;
  const step = stepPart === undefined ? 1 : Number(stepPart);

  let lo: number;
  let hi: number;
  if (rangePart === '*' || rangePart === '?') {
    lo = min;
    hi = max;
  } else if (rangePart.includes('-')) {
    const [a, b] = rangePart.split('-');
    if (!/^\d+$/.test(a ?? '') || !/^\d+$/.test(b ?? '')) return false;
    lo = Number(a);
    hi = Number(b);
  } else {
    if (!/^\d+$/.test(rangePart)) return false;
    lo = Number(rangePart);
    // `a/n` means "from a, every n, to the end of the field".
    hi = stepPart === undefined ? lo : max;
  }

  if (lo < min || hi > max || lo > hi) return false;
  return value >= lo && value <= hi && (value - lo) % step === 0;
}

function matchField(field: string, value: number, min: number, max: number): boolean {
  return field.split(',').some((part) => matchPart(part.trim(), value, min, max));
}

/** True when the 5-field expression fires at this minute (UTC). */
export function matchesCron(expression: string, date: Date): boolean {
  const fields = (ALIASES[expression.trim()] ?? expression).trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];

  const value = {
    minute: date.getUTCMinutes(),
    hour: date.getUTCHours(),
    dom: date.getUTCDate(),
    month: date.getUTCMonth() + 1,
    dow: date.getUTCDay(),
  };

  if (!matchField(minute, value.minute, 0, 59)) return false;
  if (!matchField(hour, value.hour, 0, 23)) return false;
  if (!matchField(month, value.month, 1, 12)) return false;

  const domMatch = matchField(dom, value.dom, 1, 31);
  // Day-of-week is 0-6 (Sun-Sat); 7 is accepted as a second spelling of Sunday.
  const dowMatch = matchField(dow, value.dow, 0, 6) || (value.dow === 0 && matchField(dow, 7, 0, 7));
  // Classic cron: when BOTH day fields are restricted, either may match;
  // otherwise both must (the unrestricted one always matches).
  const domRestricted = dom !== '*';
  const dowRestricted = dow !== '*';
  return domRestricted && dowRestricted ? domMatch || dowMatch : domMatch && dowMatch;
}

/**
 * The expression a schedule workflow stores: `{ cron }` (builder) or
 * `{ schedule }` (prebuilt recipe). Null when neither is a non-empty string.
 */
export function readScheduleCron(config: unknown): string | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const record = config as Record<string, unknown>;
  for (const key of ['cron', 'schedule']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * The latest minute in `[from, to]` the expression fires, or null.
 *
 * Used by the scheduled-workflow runner to dedupe: two overlapping cron ticks
 * (or a late tick) resolve to the same minute, and a `workflow_executions` row
 * at/after it means the workflow already ran for that occurrence.
 */
export function latestCronMatch(expression: string, from: Date, to: Date): Date | null {
  const cursor = new Date(to);
  cursor.setUTCSeconds(0, 0);
  const floor = new Date(from);
  floor.setUTCSeconds(0, 0);

  for (let i = 0; i <= MAX_MINUTES_SCANNED; i++) {
    if (cursor < floor) return null;
    if (matchesCron(expression, cursor)) return new Date(cursor);
    cursor.setUTCMinutes(cursor.getUTCMinutes() - 1);
  }
  return null;
}
