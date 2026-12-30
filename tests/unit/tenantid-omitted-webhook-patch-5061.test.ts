/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5061 — PATCH /api/tenant/webhooks/[id] spread the full `.returning()` row into its
 * response, so `tenantId` shipped with every webhook update. The secret was already
 * masked; the tenant key was not.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(process.cwd(), 'app/api/tenant/webhooks/[id]/route.ts'), 'utf8');

describe('#5061 webhook PATCH response', () => {
  it('strips the tenant key from the returned row before spreading it', () => {
    expect(src).toMatch(/\.\.\.stripTenantId\(row\)/);
  });

  it('no longer spreads the raw row', () => {
    expect(src).not.toMatch(/\.\.\.row\s*,/);
  });
});
