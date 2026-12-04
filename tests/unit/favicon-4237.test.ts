import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// #4237 — GET /favicon.ico returned 404 on every visit.
describe('favicon present (#4237)', () => {
  it('provides app/favicon.ico and a Next app/icon.* fallback', () => {
    expect(existsSync(join(process.cwd(), 'app/favicon.ico'))).toBe(true);
    expect(existsSync(join(process.cwd(), 'app/icon.svg'))).toBe(true);
  });
});
