import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4115: calendar is hydration-safe and light-only chips use tokens', () => {
  const calendar = read('app', 'tenant', 'calendar', 'page.tsx');

  it('defers clock-derived rendering to after mount', () => {
    expect(calendar).toMatch(/const \[mounted, setMounted\] = useState\(false\)/);
    expect(calendar).toMatch(/useEffect\(\(\) => \{ setMounted\(true\); \}, \[\]\)/);
    expect(calendar).toMatch(/const todayLocal = mounted \?/);
    expect(calendar).toMatch(/const nextWeekLocal = mounted \?/);
    expect(calendar).toMatch(/\{mounted \? \(viewMode === 'day'/);
    expect(calendar).not.toMatch(/const todayLocal = new Date\(\)\.toLocaleDateString/);
  });

  it('does not highlight "today" before mount', () => {
    expect(calendar.match(/mounted && isToday\(day\) \?/g)?.length).toBe(2);
    expect(calendar.match(/isToday\(day\) \?/g)?.length).toBe(2);
  });

  it('replaces hardcoded light-only chips in form analytics', () => {
    const src = read('app', 'tenant', 'forms', '[id]', 'analytics', 'page.tsx');
    expect(src).not.toMatch(/text-gray-500 hover:text-gray-800/);
    expect(src).not.toMatch(/bg-blue-50\b/);
    expect(src).not.toMatch(/bg-green-50\b/);
    expect(src).not.toMatch(/bg-purple-50\b/);
    expect(src).not.toMatch(/bg-gray-900 text-white/);
    expect(src).toMatch(/text-muted-foreground hover:text-foreground/);
    expect(src).toMatch(/bg-primary\/10/);
    expect(src).toMatch(/bg-popover text-popover-foreground/);
  });

  it('uses token fallbacks for status/rank badges', () => {
    expect(read('app', 'tenant', 'emails', 'page.tsx')).not.toMatch(/bg-green-100 text-green-700/);
    expect(read('app', 'tenant', 'leaderboards', 'leaderboards-client.tsx')).not.toMatch(/bg-yellow-100 text-yellow-800/);
    expect(read('app', 'tenant', 'meetings', 'page.tsx')).not.toMatch(/bg-gray-100 text-gray-700/);
    for (const page of ['quotes', 'invoices', 'orders']) {
      expect(read('app', 'tenant', page, 'page.tsx')).not.toMatch(/\|\| 'bg-slate-100'/);
    }
  });
});
