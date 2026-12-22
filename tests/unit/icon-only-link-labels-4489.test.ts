/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4489 — icon-only links carry an accessible name.
 *
 * The button pass left a second family: back-arrow and log links whose only
 * child is an icon. A screen reader announced "link" with no destination.
 * Each case pins the name that replaced it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CASES: Array<{ file: string; labels: string[] }> = [
  { file: 'app/superadmin/templates/[id]/page.tsx', labels: ['aria-label="Back to templates"'] },
  { file: 'app/superadmin/tenants/[id]/page.tsx', labels: ['aria-label="Back to tenants"'] },
  { file: 'app/superadmin/tenants/[id]/roles/page.tsx', labels: ['aria-label="Back to tenants"'] },
  { file: 'app/superadmin/users/[id]/page.tsx', labels: ['aria-label="Back to users"'] },
  { file: 'app/tenant/companies/[id]/page.tsx', labels: ['aria-label="Back to companies"'] },
  { file: 'app/tenant/forms/builder/page.tsx', labels: ['aria-label="Back to forms"'] },
  { file: 'app/tenant/settings/webhooks/page.tsx', labels: ['aria-label="View webhook delivery logs"'] },
  { file: 'app/tenant/tasks/kanban/kanban-client.tsx', labels: ['aria-label="Back to tasks"'] },
  { file: 'app/tenant/tickets/kanban/kanban-client.tsx', labels: ['aria-label="Back to tickets"'] },
  { file: 'components/shared/breadcrumb.tsx', labels: ['aria-label="Dashboard home"'] },
  { file: 'components/tenant/deal-detail-client.tsx', labels: ['aria-label="Back to deals"'] },
  { file: 'components/tenant/task-detail-client.tsx', labels: ['aria-label="Back to tasks"'] },
];

describe('icon-only links (#4489)', () => {
  for (const { file, labels } of CASES) {
    it(file, () => {
      const src = readFileSync(join(process.cwd(), file), 'utf8');
      for (const label of labels) expect(src, `${file} lost ${label}`).toContain(label);
    });
  }
});
