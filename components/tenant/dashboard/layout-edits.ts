/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

import type { DashboardLayoutItem } from '@/types/dashboard';

/**
 * Pure layout edits for the dashboard customizer (#4773).
 *
 * The grid persists the whole layout through `PUT /api/tenant/dashboard/layout`,
 * so every edit is "produce the next array or null when nothing changed".
 * Kept out of the component so ordering and position renumbering are testable
 * without a DOM.
 */
export function reorderLayout(
  layout: DashboardLayoutItem[],
  activeId: string,
  overId: string,
): DashboardLayoutItem[] | null {
  const oldIndex = layout.findIndex((item) => item.widget === activeId);
  const newIndex = layout.findIndex((item) => item.widget === overId);
  if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return null;

  const next = [...layout];
  const [moved] = next.splice(oldIndex, 1);
  if (!moved) return null;
  next.splice(newIndex, 0, moved);
  return next.map((item, position) => ({ ...item, position }));
}

export function hideWidget(
  layout: DashboardLayoutItem[],
  widgetId: string,
): DashboardLayoutItem[] | null {
  if (!layout.some((item) => item.widget === widgetId)) return null;
  return layout
    .filter((item) => item.widget !== widgetId)
    .map((item, position) => ({ ...item, position }));
}

export function addWidget(
  layout: DashboardLayoutItem[],
  item: DashboardLayoutItem,
): DashboardLayoutItem[] | null {
  if (layout.some((existing) => existing.widget === item.widget)) return null;
  return [...layout, { ...item, position: layout.length }];
}
