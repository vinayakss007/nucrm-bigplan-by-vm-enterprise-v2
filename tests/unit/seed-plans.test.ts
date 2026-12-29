import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { PLAN_ROWS } from '../../scripts/seed/plans';

/** The production plan catalogue must match what /pricing promises, and be defined in exactly one place. */
describe('plan catalogue (scripts/seed/plans.ts)', () => {
  it('has the four canonical plan ids, with Business as `pro` (#3592, 0162)', () => {
    expect(PLAN_ROWS.map((p) => p.name)).toEqual(['Free', 'Pro', 'Business', 'Enterprise']);
    expect(PLAN_ROWS.map((p) => p.id)).toEqual(['free', 'starter', 'pro', 'enterprise']);
  });

  it('prices match the public pricing page: $0 / $29 / $79 / $199 per user per month', () => {
    expect(PLAN_ROWS.map((p) => Number(p.priceMonthly))).toEqual([0, 29, 79, 199]);
  });

  it('Free is limited to 2 users, as the pricing page states', () => {
    expect(PLAN_ROWS[0]!.maxUsers).toBe(2);
  });

  it('yearly price is cheaper than 12 monthly payments on every paid plan', () => {
    for (const p of PLAN_ROWS.filter((x) => Number(x.priceMonthly) > 0)) {
      expect(Number(p.priceYearly)).toBeLessThan(Number(p.priceMonthly) * 12);
    }
  });

  it('plan ids and sort order are unique and ascending', () => {
    expect(new Set(PLAN_ROWS.map((p) => p.id)).size).toBe(PLAN_ROWS.length);
    expect(PLAN_ROWS.map((p) => p.sortOrder)).toEqual([0, 1, 2, 3]);
  });

  it('the dev seed and the production seed share this one definition (no second copy to drift)', () => {
    const dev = readFileSync('scripts/seed-dev.ts', 'utf8');
    expect(dev).toMatch(/from '\.\/seed\/plans'/);
    expect(dev).not.toMatch(/const PLAN_ROWS\s*=/);
    const prod = readFileSync('scripts/seed-plans.ts', 'utf8');
    expect(prod).toMatch(/from '\.\/seed\/plans'/);
    expect(prod).toMatch(/onConflictDoNothing\(\)/); // never overwrites an operator-edited plan
  });
});
