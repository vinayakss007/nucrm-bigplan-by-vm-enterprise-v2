/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4489 — icon-only buttons on the webhook settings page have a name.
 *
 * A screen reader used to announce four identical "button"s per webhook row
 * (close, copy secret, hide secret, delete). Each now carries a specific
 * accessible name; this pins them so a refactor cannot silently drop one.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = 'app/tenant/settings/webhooks/page.tsx';

describe('webhook settings icon buttons (#4489)', () => {
  const src = readFileSync(join(process.cwd(), FILE), 'utf8');

  it.each([
    'aria-label="Close new webhook form"',
    'aria-label="Copy signing secret"',
    'aria-label="Hide signing secret"',
    'aria-label={`Delete webhook ${wh.name}`}',
  ])('carries %s', (label) => {
    expect(src).toContain(label);
  });
});
