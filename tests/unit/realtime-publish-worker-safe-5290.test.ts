import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('#5290 the realtime publisher loads in the worker', () => {
  it('does not import the server-only marker (it throws under node --import tsx)', () => {
    const src = readFileSync('lib/realtime/publish.ts', 'utf8');
    expect(src).not.toMatch(/^\s*import\s+['"]server-only['"]/m);
  });
});
