// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #4393 — canvas charts must carry their data in an accessible form.
 *
 * Line/pie charts painted values only into pixels: a screen-reader user got
 * a canvas and nothing else (the pie had not even a legend). They are now
 * `role="img"` with a label listing every point/slice. The donut canvas is
 * decorative next to its DOM legend (hidden from AT, raw values added
 * sr-only beside the percents), and ProgressBar exposes real
 * progressbar semantics instead of a bare coloured div.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DonutChart, LineChart, PieChart, ProgressBar } from '@/components/ui/components/charts';

const DATA = [
  { label: 'Mon', value: 3 },
  { label: 'Tue', value: 7 },
];

describe('#4393 canvas chart summaries', () => {
  it('line chart names every point', () => {
    render(<LineChart data={DATA} />);
    expect(screen.getByRole('img', { name: 'Line chart: Mon: 3, Tue: 7' })).toBeTruthy();
  });

  it('pie chart names every slice with its share', () => {
    render(
      <PieChart
        data={[
          { label: 'Alpha', value: 10 },
          { label: 'Beta', value: 30 },
        ]}
      />,
    );
    expect(screen.getByRole('img', { name: 'Pie chart: Alpha: 10 (25%), Beta: 30 (75%)' })).toBeTruthy();
  });

  it('empty canvas charts say they have no data', () => {
    render(<LineChart data={[]} />);
    expect(screen.getByRole('img', { name: 'Line chart: no data' })).toBeTruthy();
  });

  it('donut canvas is hidden from AT and the legend carries raw values sr-only', () => {
    const { container } = render(
      <DonutChart
        data={[
          { label: 'Alpha', value: 10 },
          { label: 'Beta', value: 30 },
        ]}
      />,
    );
    expect(container.querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.textContent).toContain('(10)');
    expect(container.textContent).toContain('(30)');
    expect(container.textContent).toContain('25%');
  });

  it('progress bar exposes valuemin/max/now and its label', () => {
    render(<ProgressBar value={40} max={100} label="Storage used" />);
    const bar = screen.getByRole('progressbar', { name: 'Storage used' });
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect(bar.getAttribute('aria-valuenow')).toBe('40');
  });

  it('progress bar clamps an over-max value', () => {
    render(<ProgressBar value={140} max={100} label="Storage used" />);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100');
  });
});
