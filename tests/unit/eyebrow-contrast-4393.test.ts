/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #4393 — marketing eyebrows and legal-index links must clear AA contrast.
 *
 * `text-slate-500` (#64748b) measures ~3.8:1 on the dark marketing canvas
 * (#171511) and ~4.1:1 on the light home surfaces — below the 4.5:1 AA
 * floor for small text. Axe flagged the footer instances on #, /pricing and
 * /modules (#4420); the same class on the mega-menu headings, the legal
 * index and the abetworks card failed the same way wherever rendered.
 * These surfaces now use `text-slate-400` (~7.1:1 on dark; the home-header
 * override already remaps it on the light glass). This screen keeps
 * slate-500 off the eyebrow class in the three files that carry it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname!, '..', '..');

const FILES = [
  'components/marketing/site-header.tsx',
  'components/marketing/legal-shell.tsx',
  'app/(marketing)/abetworks/page.tsx',
];

describe('#4393 marketing eyebrow contrast', () => {
  it('no mk-eyebrow renders in text-slate-500', () => {
    for (const rel of FILES) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, `${rel} eyebrow must not use text-slate-500`).not.toMatch(/mk-eyebrow[^"]*text-slate-500/);
    }
  });

  it('legal index links are not text-slate-500 either', () => {
    const src = readFileSync(join(ROOT, 'components/marketing/legal-shell.tsx'), 'utf8');
    expect(src).not.toContain('text-slate-500');
  });
});
