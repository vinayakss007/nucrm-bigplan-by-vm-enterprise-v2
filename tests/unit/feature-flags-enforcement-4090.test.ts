import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * #4090 — a declared flag without an enforcement point is a false claim of
 * controlled rollout. This screen ties each default flag to the route that
 * actually evaluates it.
 */
const ENFORCEMENT: Record<string, string> = {
  'realtime-notifications': 'app/api/tenant/notifications/stream/route.ts',
  'ai-lead-scoring': 'app/api/tenant/admin/lead-scoring/route.ts',
};

describe('feature flag enforcement (#4090)', () => {
  const flags = readFileSync('lib/feature-flags.ts', 'utf8');

  it('declares no flag without an enforcement point', () => {
    const defaults = flags.match(/const DEFAULT_FLAGS[\s\S]*?\n};/)?.[0] ?? '';
    const declared = [...defaults.matchAll(/'([a-z-]+)':\s*\{/g)].map(m => m[1]!);
    expect(declared.sort()).toEqual(Object.keys(ENFORCEMENT).sort());
  });

  for (const [flag, file] of Object.entries(ENFORCEMENT)) {
    it(`${flag} is enforced in ${file}`, () => {
      const source = readFileSync(file, 'utf8');
      expect(source).toContain('requireFeatureFlag');
      expect(source).toContain(flag);
    });
  }
});
