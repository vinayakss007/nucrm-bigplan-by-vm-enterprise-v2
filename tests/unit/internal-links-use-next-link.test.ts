/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Internal navigation in the app shell goes through next/link.
 *
 * A plain <a href="/..."> forces a full document reload and drops the client
 * router cache; these were the remaining app (non-marketing, non-error
 * boundary) anchors. Error boundaries keep the plain anchor on purpose: it
 * still works when the router itself is what failed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CASES: Array<{ file: string; hrefs: string[] }> = [
  { file: 'app/superadmin/monitoring/page.tsx', hrefs: ['/superadmin/docs'] },
  { file: 'app/superadmin/errors/page.tsx', hrefs: ['/superadmin/docs'] },
  { file: 'app/tenant/settings/billing/invoices/page.tsx', hrefs: ['/tenant/settings/billing'] },
  { file: 'app/tenant/settings/general/page.tsx', hrefs: ['/tenant/settings/billing'] },
  { file: 'app/tenant/settings/at-risk-rules/page.tsx', hrefs: ['/tenant/ai/at-risk'] },
  { file: 'app/tenant/automation/page.tsx', hrefs: ['/tenant/automation/builder'] },
  { file: 'app/tenant/esignature/page.tsx', hrefs: ['/tenant/documents'] },
  { file: 'app/auth/verify-email/page.tsx', hrefs: ['/tenant/dashboard', '/auth/login'] },
  { file: 'app/auth/invite/page.tsx', hrefs: ['/auth/login'] },
];

describe('internal anchors use next/link', () => {
  for (const { file, hrefs } of CASES) {
    it(file, () => {
      const src = readFileSync(join(process.cwd(), file), 'utf8');
      expect(src).toContain("import Link from 'next/link'");
      for (const href of hrefs) {
        expect(src, `${file} still has a plain anchor to ${href}`).not.toContain(`<a href="${href}"`);
        expect(src, `${file} lost the Link to ${href}`).toContain(`<Link href="${href}"`);
      }
    });
  }
});
