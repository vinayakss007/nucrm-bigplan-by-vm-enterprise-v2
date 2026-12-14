/**
 * #4670 — lead-warming processed today's events twice and could not record AI
 * usage.
 *
 * - An event with `send_days_before = 0` matches BOTH the "on the day" and the
 *   "N days before" windows, so the naive concat queued two messages per
 *   contact (measured: 36 contacts → 72 messages).
 * - `action: 'lead_warming_message_gen'` is not in the pinned
 *   `chk_ai_activity_action` vocabulary, so every warming AI call's activity
 *   insert was rejected and usage/billing never saw it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname!, '../..');
const engine = readFileSync(join(ROOT, 'lib/lead-warming/engine.ts'), 'utf8');

describe('lead-warming event processing (#4670)', () => {
  it('merges the two event windows by id instead of concatenating them', () => {
    expect(engine).toContain('new Map([...todayEvents, ...upcomingEvents].map(e => [e.id, e])).values()');
    expect(engine).not.toContain('const allTodayEvents = [...todayEvents, ...upcomingEvents]');
  });

  it('records AI usage under an action the activity vocabulary admits', () => {
    expect(engine).not.toContain("action: 'lead_warming_message_gen'");
    expect(engine).toMatch(/action: 'draft',/);
  });
});
