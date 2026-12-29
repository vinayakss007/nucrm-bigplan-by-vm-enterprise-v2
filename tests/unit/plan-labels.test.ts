import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { planLabel, PLAN_LABELS, PLAN_IDS } from '@/lib/billing/plan-labels';
import { PLAN_ROWS } from '../../scripts/seed/plans';
import { PLANS } from '@/lib/marketing/pricing';

describe('plan display names (0162)', () => {
  it('maps ids to the sold names without changing any id', () => {
    expect(planLabel('free')).toBe('Free');
    expect(planLabel('starter')).toBe('Pro');
    expect(planLabel('pro')).toBe('Business');
    expect(planLabel('enterprise')).toBe('Enterprise');
  });

  it('lists plan ids in display order (super admin tenant dropdowns)', () => {
    expect(PLAN_IDS).toEqual(['free', 'starter', 'pro', 'enterprise', 'lifetime']);
  });

  it('passes unknown ids through and tolerates empty input', () => {
    expect(planLabel('custom-plan')).toBe('custom-plan');
    expect(planLabel(undefined)).toBe('');
    expect(planLabel(null)).toBe('');
  });

  it('agrees with the seed catalogue and the pricing page', () => {
    for (const row of PLAN_ROWS) expect(PLAN_LABELS[row.id], row.id).toBe(row.name);
    for (const plan of PLANS) expect(PLAN_LABELS[plan.id], plan.id).toBe(plan.name);
  });

  it('the migration renames only rows still carrying the old default name', () => {
    const up = readFileSync('drizzle/migrations/0162_plan_display_names.sql', 'utf8');
    expect(up).toMatch(/WHERE id = 'starter' AND name = 'Starter'/);
    expect(up).toMatch(/WHERE id = 'pro' AND name = 'Professional'/);
    expect(up).toMatch(/set_config\('app\.is_super_admin', 'true', true\)/);
    const journal = readFileSync('drizzle/migrations/meta/_journal.json', 'utf8');
    expect(journal).toContain('"tag": "0162_plan_display_names"');
  });
});
