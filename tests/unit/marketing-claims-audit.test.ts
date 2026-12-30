/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Marketing-claims audit: the public copy must describe what the code does today.
 *
 * - Signup creates a trial that locks the workspace when it ends
 *   (lib/auth/api-handlers.ts, app/api/cron/trial-check, lib/tenant/context.ts),
 *   so nothing may say "free forever" or promise a read-only downgrade.
 * - Plan checkout bills quantity 1 per workspace (lib/stripe/checkout-line-item.ts).
 * - A module priced above 0 on a plan in lib/modules/registry.ts is a paid add-on there.
 * - lib/dlp.ts, lib/field-encryption.ts and lib/modules/sdk/loader.ts have no callers,
 *   point-in-time recovery is a stored toggle, mailbox sync only reads, custom domains
 *   are never routed and the service worker has no offline queue.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLAN_MATRIX, PLANS, PRICING_FAQ } from '@/lib/marketing/pricing';
import { MODULES } from '@/lib/marketing/modules';
import { BUILTIN_MODULES } from '@/lib/modules/registry';
import { buildCheckoutLineItem } from '@/lib/stripe/checkout-line-item';

const ROOT = process.cwd();
const MARKETING_DIRS = ['app/(marketing)', 'lib/marketing', 'components/marketing'];
// solutions/[slug] is owned by open PR #5260. The DPA and privacy notice are
// legal text corrected on their own branch (fix/legal-dpa-claims-audit).
const SKIP = new Set([
  join('app/(marketing)', 'solutions', '[slug]', 'page.tsx'),
  join('app/(marketing)', 'legal', 'dpa', 'page.tsx'),
  join('app/(marketing)', 'legal', 'privacy', 'page.tsx'),
]);

function walk(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) return walk(rel);
    return /\.(ts|tsx)$/.test(name) && !SKIP.has(rel) ? [rel] : [];
  });
}

const MARKETING_TEXT = MARKETING_DIRS.flatMap(walk)
  .map((file) => readFileSync(join(ROOT, file), 'utf8'))
  .join('\n');

/** Modules that are sold as a paid add-on on a plan, per the registry. */
function paidAddOns(plan: 'starter' | 'pro') {
  return BUILTIN_MODULES.filter((m) => (m.pricing?.[plan]?.price ?? 0) > 0);
}

describe('marketing claims match shipped behaviour', () => {
  it('describes Free as a trial, not a permanent plan', () => {
    const free = PLANS.find((p) => p.id === 'free')!;
    expect(free.period).toMatch(/trial/i);
    expect(free.period).not.toMatch(/forever/i);
    expect(MARKETING_TEXT).not.toMatch(/free plan,? (always|forever)|\$0 forever|free plan forever/i);
    const trialFaq = PRICING_FAQ.find((f) => /trial ends/i.test(f.q))!;
    expect(trialFaq.a).toMatch(/locked/i);
    expect(trialFaq.a).not.toMatch(/read-only|drops back to the Free plan/i);
  });

  it('prices plans per workspace, matching the quantity-1 checkout line item', () => {
    expect(buildCheckoutLineItem({ tenantId: 't', mode: 'subscription', priceId: 'price_x' }).quantity).toBe(1);
    for (const plan of PLANS.filter((p) => p.id !== 'free')) {
      expect(plan.period, plan.id).toMatch(/per workspace/);
    }
    expect(MARKETING_TEXT).not.toMatch(/per user \/ month|pricing is per user|priced per user plus|billed per user|per user, plus/i);
  });

  it('does not list registry add-ons as included on Pro or Business', () => {
    for (const planId of ['starter', 'pro'] as const) {
      const plan = PLANS.find((p) => p.id === planId)!;
      const included = plan.includes.filter((line) => !/add-on/i.test(line)).join(' | ').toLowerCase();
      for (const mod of paidAddOns(planId)) {
        const marketing = MODULES.find((m) => m.id === mod.id);
        expect(marketing?.includedIn, mod.id).not.toContain(planId);
        expect(included, `${planId} lists ${mod.name} as included`).not.toContain(mod.name.toLowerCase());
      }
    }
    const business = PLANS.find((p) => p.id === 'pro')!.includes.join(' ');
    expect(business).not.toMatch(/AI assistant: drafting|Compliance suite with GDPR|Industry blueprints and calculated fields/);
  });

  it('marks module-gated matrix rows as add-ons on Business', () => {
    const rows = PLAN_MATRIX.flatMap((g) => g.rows);
    const cell = (label: string) => rows.find((r) => r.label === label);
    for (const label of ['AI email drafting', 'Lead warming with reply intent', 'Custom report builder', 'Calculated fields', 'GDPR requests and retention policies', 'Visual workflow builder', 'Tickets with notes and assignment']) {
      expect(cell(label)?.pro, label).toBe('Add-on');
      expect(cell(label)?.enterprise, label).toBe(true);
    }
  });

  it('does not claim an enforced one-pipeline limit on Free', () => {
    const free = PLANS.find((p) => p.id === 'free')!;
    expect(free.limits.find((l) => l.label === 'Pipelines')).toBeUndefined();
    expect(free.includes.join(' ')).not.toMatch(/one pipeline/i);
    expect(PLAN_MATRIX.flatMap((g) => g.rows).find((r) => r.label === 'Pipelines')?.free).not.toBe('1');
  });

  it('drops claims for features with no working code path', () => {
    for (const claim of [
      /\bDLP\b/,
      /data-loss-prevention/i,
      /field-level encryption/i,
      /point-in-time/i,
      /two-way (mailbox )?sync/i,
      /discovers the request patterns/i,
      /module SDK/i,
      /queued actions/i,
      /offline-capable/i,
      /colours and (custom )?domain/i,
      /visible to your administrators/i,
      /Payment tracking against invoices/i,
      // Retention rows are metadata; no job deletes data under them (register reg:2117).
      /auto-cleanup|expire data (automatically|on a schedule)|Retention policies applied/i,
    ]) {
      expect(MARKETING_TEXT, String(claim)).not.toMatch(claim);
    }
  });

  it('keeps the Refunds page consistent with the Terms on uptime commitments', () => {
    const refunds = readFileSync(join(ROOT, 'app/(marketing)/legal/refunds/page.tsx'), 'utf8');
    const terms = readFileSync(join(ROOT, 'app/(marketing)/legal/terms/page.tsx'), 'utf8');
    expect(terms).toMatch(/below Enterprise[\s\S]{0,80}without a contractual uptime commitment/);
    expect(refunds).not.toMatch(/uptime commitment\s+in your plan/);
    expect(refunds).toMatch(/Plans below Enterprise carry no contractual uptime commitment/);
  });
});
