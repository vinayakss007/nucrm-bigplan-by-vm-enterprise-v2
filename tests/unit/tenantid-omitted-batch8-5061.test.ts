/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(process.cwd(), 'app/api/tenant', p), 'utf8');

// Each entry: a route that returned a bare select()/returning() row, and the stripped response it must now send.
const CASES: [string, RegExp][] = [
  ['admin/ai-templates/route.ts', /templates: stripTenantIdMany\(rows\)/],
  ['admin/lead-scoring/route.ts', /rules: stripTenantIdMany\(rows\)/],
  ['analytics/scheduled-reports/route.ts', /data: stripTenantIdMany\(reports\)/],
  ['billing/dunning/route.ts', /\.\.\.stripTenantId\(newSettings\)/],
  ['esignature/route.ts', /data: stripTenantIdMany\(data\)/],
  ['esignature/route.ts', /data: stripTenantId\(request/],
  ['lead-warming/campaigns/route.ts', /data: stripTenantIdMany\(campaigns\)/],
  ['lead-warming/campaigns/[id]/route.ts', /data: stripTenantId\(campaign\)/],
  ['lead-warming/events/route.ts', /data: stripTenantIdMany\(events\)/],
  ['lead-warming/events/route.ts', /data: stripTenantId\(event\)/],
  ['permissions/approvals/route.ts', /data: stripTenantIdMany\(results\)/],
  ['sms/route.ts', /data: stripTenantIdMany\(data\)/],
  ['teams/[id]/members/route.ts', /data: stripTenantId\(member\)/],
  ['views/route.ts', /data: stripTenantIdMany\(views\)/],
  ['deals/[id]/forecast/route.ts', /data: stripTenantId\(forecast\)/],
  ['documents/route.ts', /documents: stripTenantIdMany\(docs\), folders: stripTenantIdMany\(folders\)/],
  ['inbox/[threadId]/route.ts', /thread: stripTenantId\(thread\)/],
];

describe('#5061 batch 8: bare-row responses strip the tenant key', () => {
  for (const [file, pattern] of CASES) {
    it(`${file} ${pattern.source}`, () => expect(read(file)).toMatch(pattern));
  }

  it('meetings POST no longer hand-projects tenantId', () => {
    expect(read('meetings/route.ts')).not.toMatch(/tenantId: row!\.tenantId/);
  });
});
