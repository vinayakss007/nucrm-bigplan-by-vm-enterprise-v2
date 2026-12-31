/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Recently viewed records for the ⌘K palette (UX audit plan item 3).
 *
 * Client-only, in localStorage, one key per tenant AND user so a shared
 * browser never shows one user's records to another. Each entry holds only
 * id, type, label and URL plus a timestamp: no other record data is cached.
 * The list is capped at {@link RECENT_RECORDS_MAX} entries (a few hundred
 * bytes, far under the 2 MB localStorage budget in the global standards) and
 * entries older than {@link RECENT_RECORDS_TTL_MS} are evicted on read.
 *
 * The stored list is a hint, not an authority: opening an entry goes through
 * the detail page, which applies the normal permission checks.
 */

export const RECENT_RECORD_TYPES = ['contact', 'company', 'deal', 'lead'] as const;
export type RecentRecordType = (typeof RECENT_RECORD_TYPES)[number];

export interface RecentRecord {
  type: RecentRecordType;
  id: string;
  label: string;
  url: string;
  /** Epoch ms of the last visit. */
  at: number;
}

export const RECENT_RECORDS_MAX = 8;
export const RECENT_RECORDS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const RECENT_RECORD_LABEL_MAX = 120;

const KEY_PREFIX = 'nucrm_recent_records';

const PATH: Record<RecentRecordType, string> = {
  contact: '/tenant/contacts',
  company: '/tenant/companies',
  deal: '/tenant/deals',
  lead: '/tenant/leads',
};

// Record ids are UUIDs; accept any URL-safe id but nothing that could change
// the path (slashes, dots, query or fragment characters).
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Storage key for this tenant and user, or null when either is unknown. */
export function recentRecordsKey(tenantId: string | null | undefined, userId: string | null | undefined): string | null {
  if (!tenantId || !userId) return null;
  return `${KEY_PREFIX}:${tenantId}:${userId}`;
}

/** Detail-page URL for a record. The URL is always derived, never stored as given. */
export function recentRecordUrl(type: RecentRecordType, id: string): string {
  return `${PATH[type]}/${encodeURIComponent(id)}`;
}

function isType(v: unknown): v is RecentRecordType {
  return typeof v === 'string' && (RECENT_RECORD_TYPES as readonly string[]).includes(v);
}

/** Build a clean entry, or null when the input is not a valid record visit. */
export function toRecentRecord(input: { type?: unknown; id?: unknown; label?: unknown; at?: unknown }, now: number): RecentRecord | null {
  if (!isType(input.type)) return null;
  if (typeof input.id !== 'string' || !SAFE_ID.test(input.id)) return null;
  const label = typeof input.label === 'string' ? input.label.replace(/\s+/g, ' ').trim().slice(0, RECENT_RECORD_LABEL_MAX) : '';
  if (!label) return null;
  const at = typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : now;
  return { type: input.type, id: input.id, label, url: recentRecordUrl(input.type, input.id), at };
}

/**
 * Parse a stored value. Drops malformed and expired entries, removes
 * duplicates, sorts newest first and caps the result.
 */
export function parseRecentRecords(raw: string | null, now: number): RecentRecord[] {
  if (!raw) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const out: RecentRecord[] = [];
  const sorted = data
    .map(d => (d && typeof d === 'object' ? toRecentRecord(d as Record<string, unknown>, now) : null))
    .filter((r): r is RecentRecord => r !== null && now - r.at <= RECENT_RECORDS_TTL_MS)
    .sort((a, b) => b.at - a.at);
  for (const r of sorted) {
    const k = `${r.type}:${r.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
    if (out.length === RECENT_RECORDS_MAX) break;
  }
  return out;
}

/** Put a visit at the front, replacing an earlier visit of the same record. */
export function addRecentRecord(list: readonly RecentRecord[], visit: RecentRecord): RecentRecord[] {
  return [visit, ...list.filter(r => !(r.type === visit.type && r.id === visit.id))].slice(0, RECENT_RECORDS_MAX);
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** Read the list; also writes back the cleaned list so expired entries are evicted. */
export function readRecentRecords(storage: StorageLike, key: string, now: number = Date.now()): RecentRecord[] {
  let raw: string | null = null;
  try { raw = storage.getItem(key); } catch { return []; }
  const list = parseRecentRecords(raw, now);
  if (raw !== null && JSON.stringify(list) !== raw) {
    try { storage.setItem(key, JSON.stringify(list)); } catch { /* quota or privacy mode: reading still works */ }
  }
  return list;
}

/** Record a visit. Returns the new list, or null when the visit was invalid or could not be stored. */
export function saveRecentRecord(
  storage: StorageLike,
  key: string,
  visit: { type: RecentRecordType; id: string; label: string },
  now: number = Date.now(),
): RecentRecord[] | null {
  const rec = toRecentRecord({ ...visit, at: now }, now);
  if (!rec) return null;
  const next = addRecentRecord(readRecentRecords(storage, key, now), rec);
  try {
    storage.setItem(key, JSON.stringify(next));
  } catch {
    return null;
  }
  return next;
}
