/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * A/B (#4994): phone ordering for the dashboard widget grid.
 *
 * Pure on purpose: the grid component pulls dnd-kit and every widget, while the
 * rule is just "rank the widgets a user acts on, sort the rest after them, and
 * change nothing when the flag is off".
 *
 * The classes are literal so Tailwind generates them. `order` only applies
 * below `md`, so the desktop layout (the stored drag order) is untouched.
 */
const FOCUS_ORDER: Record<string, string> = {
  'stats-pipeline': 'max-md:order-1',
  'tasks-list': 'max-md:order-2',
  'deals-closing': 'max-md:order-3',
  'follow-ups-list': 'max-md:order-4',
  'leads-pipeline': 'max-md:order-5',
};

const FOCUS_ORDER_DEFAULT = 'max-md:order-10';

export function focusOrderClass(widget: string, focus: boolean): string | undefined {
  if (!focus) return undefined;
  return FOCUS_ORDER[widget] ?? FOCUS_ORDER_DEFAULT;
}
