/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * 0158 — the "Open Errors" counter counts the errors the console lists.
 *
 * `platform_stats().unresolved_errors` used to count every unresolved
 * `error_logs` row, warnings and info included, while the dashboard's
 * recent-errors list and `/api/superadmin/stats` show only unresolved
 * error/fatal rows. The function is redefined by several migrations, so the
 * assertion walks the journal in order and grades the LAST definition that
 * ships in an up migration: an earlier file cannot undo a later one.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const MIGRATIONS = join(ROOT, 'drizzle/migrations');

interface JournalEntry { tag: string }

const entries = (JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as { entries: JournalEntry[] }).entries;

/** The body of the `unresolved_errors` subquery in a platform_stats definition. */
function unresolvedBlock(sql: string): string {
  const at = sql.indexOf("'unresolved_errors'");
  expect(at, 'no unresolved_errors entry in this definition').toBeGreaterThan(-1);
  const rest = sql.slice(at);
  const end = rest.indexOf('), 0)');
  return end === -1 ? rest : rest.slice(0, end);
}

describe('platform_stats Open Errors counter (0158)', () => {
  const definitions = entries
    .map((e) => ({ tag: e.tag, sql: readFileSync(join(MIGRATIONS, `${e.tag}.sql`), 'utf8') }))
    .filter((f) => f.sql.includes('FUNCTION public.platform_stats()'));

  it('is defined by 0158 as the last writer in the chain', () => {
    expect(definitions.at(-1)?.tag).toBe('0158_platform_stats_open_errors');
  });

  it('counts only unresolved error/fatal rows, matching the lists', () => {
    const block = unresolvedBlock(definitions.at(-1)?.sql ?? '');
    expect(block).toContain('resolved = false');
    expect(block).toContain("level IN ('error', 'fatal')");
  });

  it('restores the unfiltered count on rollback', () => {
    const down = readFileSync(join(MIGRATIONS, '0158_platform_stats_open_errors.down.sql'), 'utf8');
    const block = unresolvedBlock(down);
    expect(block).toContain('resolved = false');
    expect(block).not.toContain('level IN');
  });
});
