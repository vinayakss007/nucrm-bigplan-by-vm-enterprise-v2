/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #4393 — hover-only reveals must also appear on keyboard focus.
 *
 * Row/card actions across the tenant and super-admin surfaces were
 * `opacity-0` until `group-hover`, so a keyboard user tabbing to them (or a
 * drag handle receiving focus) saw nothing. Containers now carry
 * `focus-within:opacity-100` and buttons/selects `focus-visible:opacity-100`
 * next to every hover reveal in the files below. Decorative pointer-events
 * overlays (gradient glows, tooltips) are excluded — they are not controls.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname!, '..', '..');

const FILES = [
  'app/superadmin/tenants/[id]/roles/page.tsx',
  'app/tenant/ai/at-risk/page.tsx',
  'app/tenant/calls/page.tsx',
  'app/tenant/deals/kanban/kanban-client.tsx',
  'app/tenant/email-templates/page.tsx',
  'app/tenant/forms/builder/page.tsx',
  'app/tenant/kb/categories/page.tsx',
  'app/tenant/notifications/page.tsx',
  'app/tenant/settings/at-risk-rules/page.tsx',
  'app/tenant/settings/roles/page.tsx',
  'app/tenant/tasks/kanban/kanban-client.tsx',
  'app/tenant/tickets/kanban/kanban-client.tsx',
  'app/tenant/tickets/page.tsx',
  'components/tenant/companies-client.tsx',
  'components/tenant/contact-detail-client.tsx',
  'components/tenant/deals-client.tsx',
  'components/tenant/layout/sidebar.tsx',
  'components/tenant/leads-client-new.tsx',
  'components/tenant/project-detail-client.tsx',
  'components/tenant/saved-views.tsx',
  'components/tenant/tasks-client.tsx',
];

describe('#4393 hover reveals are keyboard-visible', () => {
  it('every interactive opacity-0/group-hover line also reveals on focus', () => {
    const offenders: string[] = [];
    for (const rel of FILES) {
      const lines = readFileSync(join(ROOT, rel), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!line.includes('opacity-0') || !line.includes('group-hover:opacity-100')) return;
        if (line.includes('pointer-events-none')) return; // decorative glow/tooltip, not a control
        if (line.includes('focus-within:opacity-100') || line.includes('focus-visible:opacity-100')) return;
        offenders.push(`${rel}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
