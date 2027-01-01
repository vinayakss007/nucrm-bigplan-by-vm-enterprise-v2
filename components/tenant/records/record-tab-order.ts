/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Canonical tab order for record pages (#4710).
 *
 *   Overview → Conversation → Tasks/Follow-ups → Related → History
 *
 * Entity-specific tabs (forecast, documents, …) follow the standard slots.
 * Pages keep their own tab ids because they drive `activeTab` state; this
 * module maps an id to its standard slot and stable-sorts, so a page only
 * declares its tabs and the order is pinned once in
 * tests/dashboard/record-tab-order-4710.test.tsx.
 *
 * Documented in docs/reference/record-page-tabs.md.
 */

export const RECORD_TAB_ORDER = [
  'overview',
  'conversation',
  'tasks',
  'followups',
  'related',
  'history',
] as const;

export type RecordTabSlot = (typeof RECORD_TAB_ORDER)[number];

/** Tab ids in use on the contact / lead / deal record pages, by standard slot. */
const TAB_SLOT: Readonly<Record<string, RecordTabSlot>> = {
  overview: 'overview',
  activity: 'conversation',
  activities: 'conversation',
  conversation: 'conversation',
  emails: 'conversation',
  tasks: 'tasks',
  followups: 'followups',
  'follow-ups': 'followups',
  related: 'related',
  leads: 'related',
  deals: 'related',
  tickets: 'related',
  calls: 'related',
  billing: 'related',
  notes: 'related',
  history: 'history',
  timeline: 'history',
};

/** Rank of a tab id; an entity-specific tab ranks after every standard slot. */
export function recordTabRank(id: string): number {
  const slot = TAB_SLOT[id];
  return slot ? RECORD_TAB_ORDER.indexOf(slot) : RECORD_TAB_ORDER.length;
}

/** Stable-sort tabs into the canonical order; unknown ids keep their order last. */
export function orderRecordTabs<T extends { id: string }>(tabs: readonly T[]): T[] {
  return tabs
    .map((tab, index) => ({ tab, index, rank: recordTabRank(tab.id) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ tab }) => tab);
}
