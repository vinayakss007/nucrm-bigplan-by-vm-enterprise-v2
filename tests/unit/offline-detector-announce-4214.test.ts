import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

// #4214 — offline status was inserted visually with no announcement, and the
// "Connection restored" state used WifiOff. Announce + correct icon.
describe('offline-detector announcement (#4214)', () => {
  const src = read('components/shared/offline-detector.tsx');

  it('announces changes politely via role=status + aria-live', () => {
    expect(src).toContain('role="status"');
    expect(src).toContain('aria-live="polite"');
    expect(src).toContain('aria-atomic="true"');
  });

  it('uses WifiOff when offline and Wifi when restored', () => {
    expect(src).toContain('offline ? <WifiOff');
    expect(src).toContain('<Wifi');
    expect(src).toContain("'Connection restored'");
    expect(src).toContain('No connection');
  });
});
