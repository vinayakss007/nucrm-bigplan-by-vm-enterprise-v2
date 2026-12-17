/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4386 — the fixed marketing header must not carry a backdrop-filter.
 *
 * `.mk-glass` is worn by the full-width fixed header on every scrolled frame,
 * so an unconditional blur there is a per-frame paint cost across the whole
 * viewport. The 0.94 alpha is what carries readability (see the comment above
 * the rule), so the tests below pin the blur to the transient mega-menu
 * overlay, behind an `@supports` gate, with a reduced-transparency off switch.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(process.cwd(), 'app/(marketing)/marketing.css'), 'utf8');

/** The declaration block of a top-level rule, without any nested media/supports wrapper. */
function block(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  return m?.[1] ?? '';
}

describe('marketing glass blur is confined to the overlay (#4386)', () => {
  it('.mk-glass itself declares no backdrop-filter', () => {
    expect(css).toContain('.mk-glass {');
    expect(block('.mk-glass')).not.toMatch(/backdrop-filter/);
  });

  it('the overlay keeps its blur only inside an @supports gate', () => {
    expect(block('.mk-overlay-glass')).toMatch(/backdrop-filter:\s*blur\(8px\) saturate\(150%\)/);
    // Every occurrence of the overlay's blur declaration sits inside the
    // `@supports (backdrop-filter: ...)` block, so a browser without
    // compositing simply paints the 0.94 background.
    const supports = css.match(/@supports \(backdrop-filter:[^\n]*\)\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(supports).toMatch(/\.mk-overlay-glass\s*\{[^}]*backdrop-filter/);
    const declaresBlur = css.match(/backdrop-filter:\s*blur\(8px\)/g) ?? [];
    const gated = supports.match(/backdrop-filter:\s*blur\(8px\)/g) ?? [];
    expect(gated.length).toBe(declaresBlur.length);
  });

  it('reduced transparency turns the overlay blur off', () => {
    const reduced = css.match(
      /@media \(prefers-reduced-transparency: reduce\)\s*\{[\s\S]*?\n\}/,
    )?.[0] ?? '';
    expect(reduced).toMatch(/\.mk-overlay-glass\s*\{\s*backdrop-filter:\s*none/);
  });
});
