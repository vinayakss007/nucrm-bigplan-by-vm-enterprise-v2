import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4133 — four dev reads at 5s meant ~48 requests/minute per open tab. */
describe('dev dashboard polling', () => {
  const source = readFileSync('app/dev/dashboard/page.tsx', 'utf8');

  it('uses a 30s interval for all four reads', () => {
    expect(source).toContain('const AUTO_REFRESH_MS = 30_000;');
    expect(source).not.toContain('refetchInterval: autoRefresh ? 5000');
    expect(source.match(/refetchInterval: autoRefresh \? AUTO_REFRESH_MS : false/g)).toHaveLength(4);
  });

  it('keeps the manual refresh button', () => {
    expect(source).toContain('🔄 Refresh');
    expect(source).toContain('dashboardQuery.refetch()');
  });
});
