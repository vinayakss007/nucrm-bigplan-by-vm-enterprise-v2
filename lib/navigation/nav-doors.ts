/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Merged sidebar "doors" and the migration of saved sidebar preferences.
 *
 * The sidebar registry (components/tenant/layout/sidebar-nav.ts) keeps every
 * page. A page whose item has `via` is not its own row: it opens from the
 * door row with that href (shown as links under the door while it is
 * active), or from the Settings hub. Everything here is pure, so the rules
 * are testable without rendering the sidebar.
 */

/** `via` value for admin and developer pages that live in the Settings hub. */
export const SETTINGS_HUB = '/tenant/settings';

export interface DoorItem {
  href: string;
  via?: string;
}

/**
 * The sidebar rows: every item without `via`, plus any merged item whose door
 * the user cannot use (hidden, locked, or missing). The fallback keeps a page
 * reachable when its door is gated more tightly than the page itself, for
 * example Emails when the email-sync module that gates Inbox is off.
 */
export function sidebarRows<T extends DoorItem>(items: readonly T[], isUsable: (item: T) => boolean): T[] {
  const byHref = new Map(items.map((i) => [i.href, i]));
  return items.filter((item) => {
    if (!item.via) return true;
    if (item.via === SETTINGS_HUB) return false;
    const door = byHref.get(item.via);
    if (!door) return true;
    // A door that is itself a Settings-hub page (Webhooks) is reached there.
    if (door.via === SETTINGS_HUB) return false;
    return !isUsable(door);
  });
}

/** The merged pages that open from a door row, in registry order. */
export function doorLinks<T extends DoorItem>(items: readonly T[], doorHref: string): T[] {
  return items.filter((i) => i.via === doorHref);
}

/** The door row a merged page belongs to, or the href itself. */
export function doorOf(items: readonly DoorItem[], href: string): string {
  const item = items.find((i) => i.href === href);
  if (!item?.via || item.via === SETTINGS_HUB) return href;
  return item.via;
}

// ── Saved preference migration ────────────────────────────────

/**
 * Old section id → new section ids, from the 8-group sidebar that predates
 * the job-based regroup. "work" held both the home rows and the core sales
 * records; the old "sales" group held the back-office that is now Finance.
 */
export const LEGACY_SECTION_IDS: Record<string, readonly string[]> = {
  work: ['home', 'sell'],
  intelligence: ['automation'],
  sales: ['finance'],
  support: ['service'],
  automate: ['automation', 'marketing'],
  analyze: ['insights'],
  data: ['insights'],
  developer: ['automation'],
};

/**
 * Open/collapsed section state saved under old ids, carried over to the new
 * ids. A value already saved under a new id wins; when several old groups map
 * to one new group, it stays open if any of them was open. Unknown ids pass
 * through untouched.
 */
export function migrateOpenSections(saved: Record<string, boolean> | null | undefined): Record<string, boolean> {
  if (!saved || typeof saved !== 'object') return {};
  const out: Record<string, boolean> = {};
  const fromLegacy: Record<string, boolean> = {};
  for (const [id, open] of Object.entries(saved)) {
    const targets = LEGACY_SECTION_IDS[id];
    if (!targets) { out[id] = !!open; continue; }
    for (const t of targets) fromLegacy[t] = (fromLegacy[t] ?? false) || !!open;
  }
  for (const [id, open] of Object.entries(fromLegacy)) if (!(id in out)) out[id] = open;
  return out;
}

/**
 * Old sidebar href → the door it now opens from. Built from the registry so it
 * cannot drift: every merged item that used to be its own row maps to its
 * door. Settings-hub pages are not mapped; their own href stays valid.
 */
export function legacyHrefMap(items: readonly DoorItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of items) {
    const door = doorOf(items, i.href);
    if (door !== i.href) out[i.href] = door;
  }
  return out;
}

/**
 * Favorites saved before the regroup. A pin on a page that is now a tab of a
 * door becomes a pin on the door, so Favorites still show one row per job.
 * If the user hid that door, the original pin is kept so it is not lost.
 * Order is preserved and duplicates are dropped.
 */
export function migratePinned(pinned: unknown, items: readonly DoorItem[], hidden: readonly string[] = []): string[] {
  if (!Array.isArray(pinned)) return [];
  const map = legacyHrefMap(items);
  const hiddenSet = new Set(hidden);
  const out: string[] = [];
  for (const href of pinned) {
    if (typeof href !== 'string') continue;
    const door = map[href];
    const next = door && !hiddenSet.has(door) ? door : href;
    if (!out.includes(next)) out.push(next);
  }
  return out;
}

/**
 * hidden_nav_items saved before the regroup. Hidden doors stay hidden. A
 * hidden merged page stays in the list, so it is left out of its door's links
 * and never comes back as a fallback row. Nothing hidden becomes visible and
 * nothing visible becomes hidden; only non-strings are dropped.
 */
export function migrateHidden(hidden: unknown): string[] {
  if (!Array.isArray(hidden)) return [];
  return [...new Set(hidden.filter((h): h is string => typeof h === 'string'))];
}
