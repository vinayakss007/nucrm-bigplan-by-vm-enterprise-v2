import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');

// #4496 item 4/5 remainder: bare toLocaleDateString() renders differ between
// the prerendered HTML (server locale/TZ) and the hydrated client, and the
// dev dashboard shipped as a production route behind only a client check.
const DATE_FILES = [
  'app/tenant/contracts/[id]/page.tsx',
  'app/tenant/contracts/page.tsx',
  'app/tenant/quotes/[id]/page.tsx',
  'app/tenant/quotes/page.tsx',
  'app/tenant/orders/[id]/page.tsx',
  'app/tenant/orders/page.tsx',
  'app/tenant/subscriptions/[id]/page.tsx',
  'app/tenant/subscriptions/page.tsx',
  // batch 2 (#4496 remainder): invoices (the originally named site), products, segments, documents, follow-ups, offers
  'app/tenant/invoices/page.tsx',
  'app/tenant/invoices/[id]/page.tsx',
  'app/tenant/products/page.tsx',
  'app/tenant/segments/page.tsx',
  'app/tenant/documents/page.tsx',
  'app/tenant/follow-ups/page.tsx',
  'app/tenant/offers/page.tsx',
];

// batch 3 (#4496 remainder): datetime renders via the shared en-US-pinned helper
const DATETIME_FILES = [
  'app/tenant/settings/webhooks/dlq/page.tsx',
  'app/tenant/settings/webhooks/logs/page.tsx',
  'app/tenant/settings/email/warmup/page.tsx',
  'app/tenant/settings/compliance/page.tsx',
  'app/tenant/settings/usage/page.tsx',
  'app/tenant/analytics/email/page.tsx',
  'app/tenant/emails/page.tsx',
  'app/tenant/offers/[id]/page.tsx',
  'app/tenant/meetings/page.tsx',
  'app/tenant/plugins/page.tsx',
  'app/tenant/activities/page.tsx',
];

describe('deterministic date rendering (#4496)', () => {
  it('swept list/detail pages use the shared formatDate', () => {
    for (const file of DATE_FILES) {
      const src = read(file);
      expect(src, `${file} lost its formatDate import`).toContain('formatDate');
      expect(src, `${file} still renders a bare toLocaleDateString()`).not.toContain('.toLocaleDateString()');
    }
  });

  it('datetime pages use the shared formatDateTimeShort', () => {
    for (const file of DATETIME_FILES) {
      const src = read(file);
      expect(src, `${file} lost its formatDateTimeShort import`).toContain('formatDateTimeShort');
      expect(src, `${file} still renders a bare toLocaleString() on a Date`).not.toMatch(/new Date\([^)]*\)\.toLocale(String|TimeString)\(\)/);
    }
  });

  it('formatDate is locale-pinned en-US (the determinism the sweep relies on)', () => {
    expect(read('lib/utils.ts')).toContain("toLocaleDateString('en-US'");
  });

  it('dev dashboard 404s in production at the server layout gate', () => {
    const layout = read('app/dev/dashboard/layout.tsx');
    expect(layout).toContain("process.env.NODE_ENV === 'production'");
    expect(layout).toContain('notFound()');
  });
});
