/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4489 — icon-only buttons on tenant pages and the portal carry a name.
 *
 * A screen reader announced rows of identical "button"s for remove / delete /
 * close / clear actions. Each case pins the accessible name that replaced them.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CASES: Array<{ file: string; labels: string[] }> = [
  { file: 'app/tenant/automation/sequences/page.tsx', labels: ['aria-label="Remove step"', 'aria-label={`Delete sequence ${seq.name}`}'] },
  { file: 'app/tenant/docs/page.tsx', labels: ['aria-label={`Copy path ${route.path}`}'] },
  { file: 'app/tenant/forms/builder/page.tsx', labels: ['aria-label="Delete field"'] },
  { file: 'app/tenant/forms/page.tsx', labels: ['aria-label="Close new form"', 'aria-label="Remove field"', 'aria-label="Delete form"'] },
  { file: 'app/tenant/integrations/page.tsx', labels: ["aria-label={inst.enabled ? 'Disable integration' : 'Enable integration'}", 'aria-label="Remove integration"'] },
  { file: 'app/tenant/kb/categories/page.tsx', labels: ['aria-label="Edit category"', 'aria-label="Delete category"'] },
  { file: 'app/tenant/notifications/page.tsx', labels: ['aria-label="Delete notification"'] },
  { file: 'app/tenant/orders/page.tsx', labels: ['aria-label="Remove line item"'] },
  { file: 'app/tenant/pipelines/page.tsx', labels: ['aria-label="Close create pipeline form"'] },
  { file: 'app/tenant/plugins/page.tsx', labels: ['aria-label="Remove action"'] },
  { file: 'app/tenant/reports/scheduled/page.tsx', labels: ['aria-label="Delete scheduled report"'] },
  { file: 'app/tenant/search/page.tsx', labels: ['aria-label="Clear search"'] },
  { file: 'app/tenant/services/page.tsx', labels: ['aria-label={`Delete service ${service.name}`}', 'aria-label="Add contact to service"'] },
  { file: 'app/portal/(protected)/tickets/[id]/page.tsx', labels: ['aria-label="Back to tickets"'] },
];

describe('tenant page icon buttons (#4489)', () => {
  for (const { file, labels } of CASES) {
    it(file, () => {
      const src = readFileSync(join(process.cwd(), file), 'utf8');
      for (const label of labels) expect(src, `${file} lost ${label}`).toContain(label);
    });
  }
});
