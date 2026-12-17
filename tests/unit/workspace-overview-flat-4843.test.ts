/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4843 — the Organization overview typed /api/tenant/workspace as
 * `{ plan, usage, tenant }` but the route answered a flat row, so every card
 * fell through to its fallback. The mismatch was pinned in the contract-shape
 * ledger; this pins the fix instead.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4843 organization overview', () => {
  it('reads the flat fields the workspace route declares', () => {
    const page = read('app/tenant/settings/admin/page.tsx');
    const route = read('app/api/tenant/workspace/route.ts');

    for (const field of [
      'plan_name', 'price_monthly', 'price_yearly', 'max_users', 'max_contacts',
      'max_deals', 'max_automations', 'current_contacts', 'current_deals', 'trial_ends_at',
    ]) {
      expect(page, `${field} read`).toContain(`orgData?.${field}`);
      expect(route, `${field} answered`).toContain(`${field}: tenant?.${field}`);
    }
  });

  it('is no longer pinned as a known mismatch', () => {
    expect(read('scripts/contract-shape-ledger.json')).not.toContain('app/tenant/settings/admin/page.tsx');
  });
});
