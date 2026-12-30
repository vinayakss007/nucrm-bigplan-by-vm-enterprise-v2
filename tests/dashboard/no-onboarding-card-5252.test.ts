import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('#5252 dashboard shows no onboarding UI', () => {
  it('does not render GettingStartedCard', () => {
    const src = readFileSync('components/tenant/dashboard-client.tsx', 'utf8');
    expect(src).not.toContain('<GettingStartedCard');
  });
});
