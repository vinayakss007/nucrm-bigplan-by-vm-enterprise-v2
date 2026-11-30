import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4125 — a queued reconnect must be cancelled on pause/unmount/disconnect. */
describe('SSE reconnect timer cleanup', () => {
  const page = readFileSync('app/superadmin/logs/page.tsx', 'utf8');

  it('stores and clears the logs-stream reconnect timer', () => {
    expect(page).toContain('let reconnectTimer: ReturnType<typeof setTimeout> | null = null;');
    expect(page).toContain('reconnectTimer = setTimeout(connect, 3000)');
    expect(page).toContain('if (reconnectTimer) clearTimeout(reconnectTimer)');
    expect(page).toContain('mounted = false;');
  });
});
