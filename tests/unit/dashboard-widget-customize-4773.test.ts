/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4773 — the dashboard layout API stored per-user positions, but the grid only
 * sorted by them: no drag/drop, no way to hide or restore a widget.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { addWidget, hideWidget, reorderLayout } from '@/components/tenant/dashboard/layout-edits';
import type { DashboardLayoutItem } from '@/types/dashboard';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

const layout: DashboardLayoutItem[] = [
  { widget: 'a', position: 0, size: '1x1' },
  { widget: 'b', position: 1, size: '1x1' },
  { widget: 'c', position: 2, size: '2x1' },
];

describe('#4773 dashboard widgets can be customized', () => {
  it('reorders and renumbers positions', () => {
    expect(reorderLayout(layout, 'c', 'a')).toEqual([
      { widget: 'c', position: 0, size: '2x1' },
      { widget: 'a', position: 1, size: '1x1' },
      { widget: 'b', position: 2, size: '1x1' },
    ]);
    expect(reorderLayout(layout, 'a', 'a')).toBeNull();
    expect(reorderLayout(layout, 'missing', 'a')).toBeNull();
  });

  it('hides a widget and closes the position gap', () => {
    expect(hideWidget(layout, 'b')).toEqual([
      { widget: 'a', position: 0, size: '1x1' },
      { widget: 'c', position: 1, size: '2x1' },
    ]);
    expect(hideWidget(layout, 'missing')).toBeNull();
  });

  it('adds a widget only when it is not already shown', () => {
    expect(addWidget(layout, { widget: 'd', position: 0, size: '1x2' })).toEqual([
      ...layout,
      { widget: 'd', position: 3, size: '1x2' },
    ]);
    expect(addWidget(layout, { widget: 'a', position: 0, size: '1x1' })).toBeNull();
  });

  it('the grid saves edits through the existing layout API', () => {
    const source = read('components/tenant/dashboard/widget-grid.tsx');
    expect(source).toContain('DndContext');
    expect(source).toContain('useSortable');
    expect(source).toContain('/api/tenant/dashboard/layout');
    expect(source).toContain("method: 'PUT'");
    expect(source).toContain('Customize');
    expect(source).toContain('Add widget');
  });
});
