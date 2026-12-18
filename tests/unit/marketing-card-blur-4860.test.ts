/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4860 — no backdrop-filter left on the marketing card and chrome surfaces.
 *
 * `.mk-card` is worn by up to ten cards on a single marketing page, and each
 * blurred card makes the compositor re-sample its backdrop whenever anything
 * behind it moves. The card's border/shadow already carry the look on the dark
 * pages (and `.mk-home` never had the blur), so the filter is gone; the app
 * preview mock and the cookie-consent banner were 90–95% opaque under their
 * `backdrop-blur` utilities, which made those filters invisible as well.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const css = read('app/(marketing)/marketing.css');

/** The declaration block of a rule, wherever it sits (root, media or supports). */
function block(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  return m?.[1] ?? '';
}

describe('marketing card and chrome surfaces carry no backdrop-filter (#4860)', () => {
  it('.mk-card itself declares no backdrop-filter', () => {
    expect(css).toContain('.mk-card {');
    expect(block('.mk-card')).not.toMatch(/backdrop-filter/);
  });

  it('.mk-home .mk-card no longer needs a blur override', () => {
    const light = css.match(/\.mk-home \.mk-card \{[^}]*\}/)?.[0] ?? '';
    expect(light).toContain('background:');
    expect(light).not.toMatch(/backdrop-filter/);
  });

  it('the app-preview mock keeps no backdrop-blur utility', () => {
    const mocks = read('components/marketing/mocks.tsx');
    expect(mocks).toContain('AppPreview');
    expect(mocks).not.toMatch(/backdrop-blur/);
  });

  it('the cookie-consent banner keeps no backdrop-blur utility', () => {
    const consent = read('components/marketing/cookie-consent.tsx');
    expect(consent).toContain('bg-[#0a1435]/95');
    expect(consent).not.toMatch(/backdrop-blur/);
  });
});
