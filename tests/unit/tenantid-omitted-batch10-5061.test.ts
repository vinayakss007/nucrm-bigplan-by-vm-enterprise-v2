/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(process.cwd(), 'app/api/tenant', p), 'utf8');

// db.query.*.findFirst/findMany without `columns` returns every column, tenantId included.
const CASES: [string, RegExp][] = [
  ['ai/insights/route.ts', /data: stripTenantIdMany\(insights\)/],
  ['billing/dunning/retry/route.ts', /data: stripTenantIdMany\(attempts\)/],
  ['billing/dunning/route.ts', /data: stripTenantId\(settings\)/],
  ['custom-fields/route.ts', /fields: stripTenantIdMany\(fields\)/],
  ['webhooks/field-mappings/route.ts', /mappings: stripTenantIdMany\(mappings\)/],
  ['workflows/route.ts', /data: stripTenantIdMany\(data\)/],
  ['workflows/route.ts', /data: stripTenantId\(result\)/],
  ['workflows/[id]/route.ts', /actions: stripTenantIdMany\(actions\)/],
  ['workflows/[id]/route.ts', /recentExecutions: stripTenantIdMany\(executions\)/],
  ['reports/[id]/route.ts', /recentExecutions: stripTenantIdMany\(executions\)/],
];

describe('#5061 batch 10: unrestricted relational-query rows strip the tenant key', () => {
  for (const [file, pattern] of CASES) {
    it(`${file} ${pattern.source}`, () => expect(read(file)).toMatch(pattern));
  }
});
