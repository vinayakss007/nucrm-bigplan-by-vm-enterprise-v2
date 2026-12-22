/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4489 — icon-only buttons in shared tenant components have a name.
 *
 * These five components are rendered on many pages, so an unnamed button here
 * is announced as a bare "button" everywhere it appears. Each case pins the
 * accessible name a screen reader gets; a refactor that drops it turns red.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

const CASES: Array<{ file: string; labels: string[] }> = [
  {
    file: 'components/tenant/advanced-search.tsx',
    labels: ['aria-label={`Remove ${key} filter: ${v}`}', 'aria-label={`Remove ${key} filter`}'],
  },
  {
    file: 'components/tenant/plan-limit-banner.tsx',
    labels: ['aria-label="Dismiss trial notice"', 'aria-label="Dismiss contact limit notice"'],
  },
  {
    file: 'components/tenant/saved-views.tsx',
    labels: ['aria-label={`Delete saved view ${v.name}`}'],
  },
  {
    file: 'components/tenant/project-detail-client.tsx',
    labels: ['aria-label={`Delete milestone ${m.title}`}'],
  },
  {
    file: 'components/tenant/leads-client-new.tsx',
    labels: ['aria-label="Clear search"'],
  },
];

describe('shared tenant icon buttons carry an accessible name (#4489)', () => {
  for (const { file, labels } of CASES) {
    it(file, () => {
      const src = readFileSync(join(ROOT, file), 'utf8');
      for (const label of labels) expect(src, `${file} lost ${label}`).toContain(label);
    });
  }
});
