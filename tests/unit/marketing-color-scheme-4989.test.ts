/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4989 — the light homepage declares a light color scheme.
 *
 * `.mk-root` pins `color-scheme: dark` for the dark marketing shell. The
 * homepage (`.mk-home`) repaints the palette to cream but inherited that
 * scheme, so a dark OS preference could repaint UA defaults (canvas, native
 * controls) under light styles. The override is scoped to the homepage.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(process.cwd(), 'app/(marketing)/marketing.css'), 'utf8');

describe('marketing color scheme (#4989)', () => {
  it('keeps the dark shell for the dark marketing pages', () => {
    expect(css).toMatch(/\.mk-root\s*\{[^}]*color-scheme:\s*dark/s);
  });

  it('pins the homepage surface to light', () => {
    expect(css).toMatch(/\.mk-root:has\(\.mk-home\)\s*\{[^}]*color-scheme:\s*light/s);
  });
});
