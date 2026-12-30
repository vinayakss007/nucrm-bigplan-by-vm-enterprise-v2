import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('#5248 leads list accepts `status` as alias of `lead_status`', () => {
  it('reads the status query param as a fallback', () => {
    const src = readFileSync('app/api/tenant/leads/route.ts', 'utf8');
    expect(src).toContain("searchParams.get('lead_status') ?? searchParams.get('status')");
  });
});
