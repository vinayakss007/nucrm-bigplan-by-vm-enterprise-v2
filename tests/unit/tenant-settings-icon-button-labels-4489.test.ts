/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4489 — icon-only buttons in tenant settings carry an accessible name.
 *
 * A screen reader announced a row of identical "button"s for edit / delete /
 * remove actions. Each case pins the name that replaced them.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CASES: Array<{ file: string; labels: string[] }> = [
  { file: 'app/tenant/settings/api-keys/page.tsx', labels: ['aria-label="Delete API key"'] },
  { file: 'app/tenant/settings/assignment-rules/page.tsx', labels: ['aria-label="Delete assignment rule"'] },
  { file: 'app/tenant/settings/at-risk-rules/page.tsx', labels: ['aria-label="Edit at-risk rule"'] },
  { file: 'app/tenant/settings/canned-responses/page.tsx', labels: ['aria-label="Edit canned response"', 'aria-label="Delete canned response"'] },
  { file: 'app/tenant/settings/hierarchy/page.tsx', labels: ['aria-label="Delete hierarchy unit"'] },
  { file: 'app/tenant/settings/import-export/page.tsx', labels: ['aria-label="Dismiss import result"'] },
  { file: 'app/tenant/settings/integrations/page.tsx', labels: ['aria-label="Delete integration"'] },
  { file: 'app/tenant/settings/localization/page.tsx', labels: ['aria-label={`Remove holiday ${h.name}`}'] },
  { file: 'app/tenant/settings/login-policy/page.tsx', labels: ['aria-label={`Remove ${ip} from allowlist`}'] },
  { file: 'app/tenant/settings/pipelines/page.tsx', labels: ['aria-label="Delete pipeline"', 'aria-label="Remove stage"'] },
  { file: 'app/tenant/settings/portal/page.tsx', labels: ['aria-label="Delete portal client"'] },
  { file: 'app/tenant/settings/roles/page.tsx', labels: ['aria-label={`Delete role ${role.name}`}'] },
  { file: 'app/tenant/settings/sla/page.tsx', labels: ['aria-label="Delete SLA policy"'] },
  { file: 'app/tenant/settings/tax/page.tsx', labels: ['aria-label="Edit tax rate"', 'aria-label="Delete tax rate"'] },
  { file: 'app/tenant/settings/territories/page.tsx', labels: ['aria-label="Delete territory"'] },
];

describe('tenant settings icon buttons (#4489)', () => {
  for (const { file, labels } of CASES) {
    it(file, () => {
      const src = readFileSync(join(process.cwd(), file), 'utf8');
      for (const label of labels) expect(src, `${file} lost ${label}`).toContain(label);
    });
  }
});
