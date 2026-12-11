/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #4393 — email-builder block controls must be visible and named for
 * keyboard users, not only on hover.
 *
 * The drag handle and the duplicate/delete toolbar sat in
 * `opacity-0 group-hover:opacity-100` containers: tabbing to them revealed
 * nothing, and the icon-only buttons had no accessible name at all
 * (axe button-name). Both containers now reveal on `focus-within`, and each
 * button carries an aria-label — the same pattern #4440 swept across the
 * tenant tables, applied to the builder canvas this sweep excluded.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname!, '..', '..');
const SRC = readFileSync(join(ROOT, 'components/tenant/email-builder/block-renderer.tsx'), 'utf8');

describe('#4393 email-builder block controls', () => {
  it('every hover-reveal container also reveals on focus-within', () => {
    const lines = SRC.split('\n');
    lines.forEach((line, i) => {
      if (!line.includes('opacity-0') || !line.includes('group-hover:opacity-100')) return;
      expect(line, `block-renderer.tsx:${i + 1} must reveal on focus-within`).toContain('focus-within:opacity-100');
    });
  });

  it('drag, duplicate and delete buttons have accessible names', () => {
    expect(SRC).toContain('aria-label="Drag to reorder block"');
    expect(SRC).toContain('aria-label="Duplicate block"');
    expect(SRC).toContain('aria-label="Delete block"');
  });
});
