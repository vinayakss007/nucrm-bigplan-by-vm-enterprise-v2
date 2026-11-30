import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(process.cwd(), 'app/dev/dashboard/page.tsx'), 'utf8');

describe('dev dashboard polling (#4133)', () => {
  it('uses a 30-second poll for all four reads', () => {
    expect(src).toContain('const DEV_REFRESH_INTERVAL_MS = 30_000;');
    expect(src.split('DEV_REFRESH_INTERVAL_MS').length - 1).toBe(5);
    expect(src).not.toContain('5000');
  });

  it('keeps the manual refresh and auto-refresh toggle', () => {
    expect(src).toContain('dashboardQuery.refetch(); logsQuery.refetch(); queriesQuery.refetch(); errorsQuery.refetch();');
    expect(src).toContain('setAutoRefresh(!autoRefresh)');
  });
});
