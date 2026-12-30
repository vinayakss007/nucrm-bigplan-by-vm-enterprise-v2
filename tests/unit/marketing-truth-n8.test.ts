/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, expect, it } from 'vitest';
import { FEATURE_CATALOG } from '@/lib/marketing/features/catalog';
import { MODULES } from '@/lib/marketing/modules';
import { PLAN_MATRIX, PLANS } from '@/lib/marketing/pricing';
import { PLATFORM_STATS } from '@/lib/marketing/site';
import { HOME_TOUR } from '@/lib/marketing/tour';
import { BUILTIN_MODULES } from '@/lib/modules/registry';

function planRow(label: string) {
  const row = PLAN_MATRIX.flatMap((group) => group.rows).find((candidate) => candidate.label === label);
  expect(row, `missing plan-matrix row: ${label}`).toBeDefined();
  return row!;
}

describe('marketing truth regressions', () => {
  it('routes quote-to-cash to the shipped pillar', () => {
    expect(HOME_TOUR.some((tab) => tab.href === '/features/quote-to-cash')).toBe(true);
    expect(HOME_TOUR.some((tab) => tab.href === '/features/revenue')).toBe(false);
  });

  it('points automation-pro at shipped screens and uses truthful capacity wording', () => {
    const registryModule = BUILTIN_MODULES.find((candidate) => candidate.id === 'automation-pro');
    expect(registryModule?.pages).toContain('/tenant/workflows');
    expect(registryModule?.pages).toContain('/tenant/sequences');
    expect(registryModule?.pages).not.toContain('/tenant/automation/builder');
    expect(registryModule?.features).not.toContain('Unlimited automations');
    expect(MODULES.find((candidate) => candidate.id === 'automation-pro')?.features).not.toContain('Unlimited automations');
  });

  it('does not retain a Beta label on shipped helpdesk', () => {
    expect(BUILTIN_MODULES.find((candidate) => candidate.id === 'service-helpdesk')?.name).toBe('Helpdesk');
    expect(BUILTIN_MODULES.some((candidate) => candidate.name.includes('Beta'))).toBe(false);
  });

  it('describes scheduled reports and exports as CSV or PDF', () => {
    const scheduled = FEATURE_CATALOG
      .flatMap((group) => group.rows)
      .find((candidate) => candidate.name === 'Scheduled reports');
    expect(scheduled?.detail).toMatch(/CSV/);
    expect(scheduled?.detail).toMatch(/PDF/);

    const analyticsPro = BUILTIN_MODULES.find((candidate) => candidate.id === 'analytics-pro');
    expect(analyticsPro?.features).toContain('CSV and PDF export');
    expect(analyticsPro?.features).not.toContain('PDF export');

    const marketingAnalytics = MODULES.find((candidate) => candidate.id === 'analytics-pro');
    expect(marketingAnalytics?.features).toContain('CSV and PDF export');
    expect(marketingAnalytics?.features).not.toContain('CSV export');
  });

  it('sells id `starter` as Pro and id `pro` as Business, matching the seed (0162)', () => {
    expect(PLANS.find((plan) => plan.id === 'starter')?.name).toBe('Pro');
    expect(PLANS.find((plan) => plan.id === 'pro')?.name).toBe('Business');
  });

  it('removes contact-band pricing language when pricing per user', () => {
    const renderedMarketing = JSON.stringify({ MODULES, PLAN_MATRIX, plans: FEATURE_CATALOG });
    expect(renderedMarketing).not.toMatch(/no contact bands/i);
  });

  it('reconciles white-label packaging', () => {
    // Custom domains are stored but never routed (marketing-claims audit), so the row no longer promises one.
    expect(planRow('White label branding (logo and colours)').pro).toBe('Limited');
    expect(planRow('White label branding (logo and colours)').enterprise).toBe(true);
  });

  it('reconciles webhook packaging and limited claims', () => {
    expect(planRow('Full REST API').free).toBe('Limited');
    expect(planRow('Full REST API').starter).toBe(true);
    expect(planRow('Webhooks with retries and dead-letter replay').free).toBe('Limited');
    expect(planRow('Webhooks with retries and dead-letter replay').enterprise).toBe(true);
    expect(PLAN_MATRIX.some((group) => group.rows.some((row) => row.label === 'Full REST API and webhooks'))).toBe(false);
  });

  it('uses the verified industry-blueprint count', () => {
    expect(PLATFORM_STATS.find((stat) => stat.label === 'Industry blueprints')?.value).toBe(13);
  });

  it('reconciles Enterprise pricing with repo billing evidence', () => {
    const enterprise = PLANS.find((plan) => plan.id === 'enterprise');
    expect(enterprise?.price).toBe('$199');
    expect(enterprise?.price).not.toBe('Custom');
    expect(enterprise?.period).toMatch(/annual billing/i);
  });

  it('does not present numeric allowances as unlimited automation', () => {
    const pro = PLANS.find((plan) => plan.id === 'pro');
    const automations = pro?.limits.find((limit) => limit.label === 'Automations')?.value;
    expect(automations).toBe('Within plan allowance');
    expect(automations).not.toBe('Unlimited');
  });
});
