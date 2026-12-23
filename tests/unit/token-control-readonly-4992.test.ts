/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4992 — the token-control API-keys tab is read-only.
 *
 * It offered Add Key / Rotate / Toggle with no endpoint behind them. Until
 * create/rotate/enable exist, the page must not render controls that do
 * nothing; the list itself stays (it reads real key usage).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = 'app/superadmin/token-control/page.tsx';

describe('token-control API keys (#4992)', () => {
  const src = readFileSync(join(process.cwd(), FILE), 'utf8');

  it('renders no key-management control without an endpoint', () => {
    expect(src).not.toContain('Add Key');
    expect(src).not.toContain('title="Rotate Key"');
    expect(src).not.toContain('title="Toggle"');
  });

  it('says where keys are managed instead', () => {
    expect(src).toContain('Managed outside the console');
  });

  it('keeps the read-only list and its honest failure state', () => {
    expect(src).toContain('Active API Keys');
    expect(src).toContain('<ReadFailure what="API keys"');
  });
});
