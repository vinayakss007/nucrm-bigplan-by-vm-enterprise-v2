import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createDealSchema } from '@/lib/api/schemas';

/** #4295: a value-only create payload must not become a zero-amount deal. */
const base = {
  title: 'Value only',
  stage_id: '00000000-0000-0000-0000-000000000001',
  pipeline_id: '00000000-0000-0000-0000-000000000001',
};

describe('deal create amount/value alias (#4295)', () => {
  it('does not inject amount=0 when the client omitted it', () => {
    const parsed = createDealSchema.parse(base);
    expect('amount' in parsed).toBe(false);
    // The route's final `?? 0` remains the default when neither is supplied.
    expect(parsed.value).toBeUndefined();
  });

  it('keeps an explicitly supplied value so the route fallback can use it', () => {
    const parsed = createDealSchema.parse({ ...base, value: 999 });
    expect(parsed.value).toBe(999);
    expect('amount' in parsed).toBe(false);
  });

  it('keeps the route fallback chain intact', () => {
    const route = readFileSync('app/api/tenant/deals/route.ts', 'utf-8');
    expect(route).toContain('const amount = v.amount ?? v.value ?? 0');
  });
});
