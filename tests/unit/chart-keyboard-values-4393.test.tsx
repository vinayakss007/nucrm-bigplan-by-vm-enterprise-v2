// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #4393 — chart values must be reachable without a mouse.
 *
 * Bar values lived only in hover tooltips on non-focusable divs. Bars are
 * now focusable `role="img"` elements labelled with their value, and the
 * tooltip also reveals on `focus-within`, so keyboard and screen-reader
 * users get the same numbers sighted mouse users get. The forms-analytics
 * bars get the same treatment (source-checked here; the page itself needs
 * an authenticated data load to render).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BarChart } from '@/components/ui/components/charts';

const ROOT = join(import.meta.dirname!, '..', '..');

describe('#4393 bar chart keyboard values', () => {
  it('each bar is a focusable image named by its label and value', () => {
    render(
      <BarChart
        data={[
          { label: 'Mon', value: 3 },
          { label: 'Tue', value: 7 },
        ]}
      />,
    );
    const bars = screen.getAllByRole('img');
    expect(bars).toHaveLength(2);
    expect(bars[0].getAttribute('aria-label')).toBe('Mon: 3');
    expect(bars[1].getAttribute('aria-label')).toBe('Tue: 7');
  });

  it('focusing a bar reveals its tooltip', () => {
    render(<BarChart data={[{ label: 'Mon', value: 3 }]} />);
    const bar = screen.getByRole('img');
    bar.focus();
    expect(document.activeElement).toBe(bar);
    const tooltip = bar.querySelector('div');
    expect(tooltip?.className).toContain('group-focus-within:opacity-100');
    expect(tooltip?.textContent).toContain('3');
  });

  it('forms-analytics bars carry the same keyboard treatment', () => {
    const src = readFileSync(join(ROOT, 'app/tenant/forms/[id]/analytics/page.tsx'), 'utf8');
    expect(src).toContain('aria-label={`${pt.count} submission');
    expect(src).toContain('group-focus-within:opacity-100');
    expect(src).toContain('tabIndex={0}');
  });
});
