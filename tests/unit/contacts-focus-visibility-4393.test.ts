/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #4393 — keyboard focus must be visible, and names must match labels.
 *
 * Two defects of the same family axe/the keyboard walk flagged:
 *  - Contacts row actions were `md:opacity-0` until row hover, so tabbing to
 *    the delete button on desktop revealed nothing. `group-focus-within`
 *    now shows them whenever focus lands inside the row group.
 *  - The super-admin profile button carried `aria-label="Account menu"`
 *    while visibly rendering initials + name + role — a Label-in-Name
 *    (WCAG 2.5.3) mismatch, the same defect #4420 removed from the tenant
 *    header. With no aria-label the accessible name comes from its contents.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname!, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('#4393 contacts row actions and profile-button names', () => {
  it('row actions appear on keyboard focus, not only on hover', () => {
    const src = read('components/tenant/contacts-client.tsx');
    expect(src).toContain('md:group-focus-within:opacity-100');
    expect(src).toContain('md:group-hover:opacity-100');
  });

  it('neither app header overrides its visible profile-button label', () => {
    for (const rel of ['components/superadmin/header.tsx', 'components/tenant/layout/header.tsx']) {
      expect(read(rel), `${rel} must not pin aria-label="Account menu"`).not.toContain('aria-label="Account menu"');
    }
  });
});
