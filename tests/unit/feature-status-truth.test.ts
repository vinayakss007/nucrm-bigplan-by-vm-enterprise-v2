import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const doc = readFileSync(join(process.cwd(), 'docs/FEATURE-DELIVERY-STATUS.md'), 'utf8');

describe('feature delivery status is current', () => {
  it('no longer claims shipped features are missing', () => {
    expect(doc).not.toContain('inlines CSV into the email body only');
    expect(doc).not.toContain('no cron generates the next invoice');
    expect(doc).not.toContain('no UI filter controls exist');
    expect(doc).not.toContain('getStatus() always returns');
  });

  it('records the shipped features with evidence', () => {
    expect(doc).toContain('Previously listed here, now SHIPPED');
    expect(doc).toContain('app/api/cron/scheduled-report-delivery/route.ts:252-283');
    expect(doc).toContain('lib/segments/evaluate.ts:266');
    expect(doc).toContain('components/tenant/leads-client-new.tsx:358-392');
  });

  it('records keyboard shortcuts as shipped, not missing', () => {
    expect(doc).toContain('components/shared/use-hotkeys.ts:1-120');
    expect(doc).toContain('#1119 | Keyboard shortcuts');
    expect(doc).not.toContain('no handlers exist for them');
  });
});
