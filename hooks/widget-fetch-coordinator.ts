'use client';
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #1993: widget-fetch coordinator.
 *
 * Every dashboard widget used to fire its own fetch on mount, on its own
 * interval tick, and again on every visibilitychange — ~15 concurrent
 * requests that each pinned a pooled DB connection. This module collects
 * widget fetches issued within a small window and collapses the whitelisted
 * /api/tenant/dashboard/widgets/* ones into a single
 * GET /api/tenant/dashboard/batch?paths=... call (which runs the handlers
 * server-side with bounded concurrency). Duplicate in-flight requests for
 * the same endpoint are deduped, and if batching fails the items fall back
 * to individual fetches so a broken batch never blanks the dashboard.
 */

const BATCH_PREFIX = '/api/tenant/dashboard/widgets/';
const BATCH_ENDPOINT = '/api/tenant/dashboard/batch';
const BATCH_WINDOW_MS = 50;

export interface WidgetFetchResult {
  status: number;
  json: unknown;
}

interface Waiter {
  path: string;
  resolve: (r: WidgetFetchResult) => void;
  reject: (e: unknown) => void;
}

let pending: Waiter[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const inflight = new Map<string, Promise<WidgetFetchResult>>();

async function fetchDirect(item: Waiter): Promise<void> {
  try {
    const res = await fetch(item.path, { credentials: 'include', signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`HTTP ${res.status}: ${body}`);
    }
    item.resolve({ status: res.status, json: await res.json() });
  } catch (err) {
    item.reject(err);
  }
}

/**
 * #4594/#4593: bound the direct fallback fan-out.
 *
 * When the batch request fails, every widget used to fall back at once, so one
 * 503 on the batch turned into a ~13-request stampede of individual fetches,
 * each pinning a pooled DB connection for its whole lifetime. That amplified
 * exactly the pool pressure that made the batch fail in the first place. A
 * small worker pool keeps the fallback from ever holding more than
 * DIRECT_CONCURRENCY connections per client while still loading every widget.
 */
const DIRECT_CONCURRENCY = 4;

async function fetchDirectBounded(items: Waiter[]): Promise<void> {
  const queue = [...items];
  const workers = Array.from(
    { length: Math.min(DIRECT_CONCURRENCY, queue.length) },
    async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        // fetchDirect settles every waiter (resolve or reject); it never throws.
        await fetchDirect(item);
      }
    },
  );
  await Promise.all(workers);
}

async function flush(): Promise<void> {
  flushTimer = null;
  const batch = pending;
  pending = [];
  if (batch.length === 0) return;

  const batchable = batch.filter(b => b.path.startsWith(BATCH_PREFIX));
  const immediate = batch.filter(b => !b.path.startsWith(BATCH_PREFIX));
  if (immediate.length > 0) void fetchDirectBounded(immediate);
  if (batchable.length === 0) return;

  const uniquePaths = [...new Set(batchable.map(b => b.path))];
  try {
    const res = await fetch(
      `${BATCH_ENDPOINT}?paths=${encodeURIComponent(uniquePaths.join(','))}`,
      { credentials: 'include', signal: AbortSignal.timeout(30_000) },
    );
    if (!res.ok) throw new Error(`batch HTTP ${res.status}`);
    const json = await res.json() as {
      data?: { results?: Record<string, { status: number; body: unknown }> };
    };
    const results = json?.data?.results ?? {};
    const unresolved: Waiter[] = [];
    for (const item of batchable) {
      const entry = results[item.path];
      if (entry && entry.status < 400) {
        item.resolve({ status: entry.status, json: entry.body });
      } else if (entry) {
        item.reject(new Error(`HTTP ${entry.status}: widget error`));
      } else {
        unresolved.push(item);
      }
    }
    if (unresolved.length > 0) void fetchDirectBounded(unresolved);
  } catch {
    void fetchDirectBounded(batchable);
  }
}

/**
 * Fetch a dashboard/widget endpoint, coalescing with any other fetches
 * scheduled within the same small window.
 */
export function fetchWidgetData(path: string): Promise<WidgetFetchResult> {
  const existing = inflight.get(path);
  if (existing) return existing;
  const promise = new Promise<WidgetFetchResult>((resolve, reject) => {
    pending.push({ path, resolve, reject });
    if (!flushTimer) flushTimer = setTimeout(() => void flush(), BATCH_WINDOW_MS);
  });
  inflight.set(path, promise);
  const clear = () => { inflight.delete(path); };
  promise.then(clear, clear);
  return promise;
}

/**
 * Shared visibilitychange subscribers — one document listener for the whole
 * page instead of one per widget (refetch-storm fix in #1993).
 */
const visibleCallbacks = new Set<() => void>();
let visibilityBound = false;

export function onTabVisible(callback: () => void): () => void {
  visibleCallbacks.add(callback);
  if (!visibilityBound && typeof document !== 'undefined') {
    visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        for (const cb of [...visibleCallbacks]) cb();
      }
    });
  }
  return () => { visibleCallbacks.delete(callback); };
}
