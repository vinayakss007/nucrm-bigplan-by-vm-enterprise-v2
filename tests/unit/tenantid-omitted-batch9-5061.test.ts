/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(process.cwd(), 'app/api/tenant', p), 'utf8');

// Full rows (findFirst without `columns`, select(), returning()) spread into a response object.
const CASES: [string, RegExp][] = [
  ['automations/[id]/route.ts', /\.\.\.stripTenantId\(automation\)/],
  ['forms/[id]/route.ts', /\.\.\.stripTenantId\(form\), submissions/],
  ['sequences/[id]/route.ts', /\.\.\.stripTenantId\(sequence\), enrollCount/],
  ['workflows/[id]/route.ts', /\.\.\.stripTenantId\(workflow\)/],
  ['billing/dunning/route.ts', /\.\.\.stripTenantId\(existingSettings\)/],
  ['invoices/route.ts', /stripTenantIdMany\(results\)\.map/],
  ['ai/email-draft/route.ts', /\.\.\.stripTenantId\(d\.draft\)/],
  ['ai/insights/route.ts', /insights: stripTenantIdMany\(savedInsights\)/],
];

describe('#5061 batch 9: spread full rows strip the tenant key', () => {
  for (const [file, pattern] of CASES) {
    it(`${file}`, () => expect(read(file)).toMatch(pattern));
  }
});
