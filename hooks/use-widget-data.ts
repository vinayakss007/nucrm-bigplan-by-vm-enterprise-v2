/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import type { DashboardDataState } from '@/types/dashboard';
import { fetchWidgetData, onTabVisible } from '@/hooks/widget-fetch-coordinator';
import { clientLogWarn } from '@/lib/client-logger';

interface UseWidgetDataOptions {
  ttl?: number
  enabled?: boolean
}

/**
 * #1993 — dashboard fan-out coordinator.
 *
 * A dashboard mount runs up to 15 widgets through this hook. Two storms made
 * every mount and every tab-focus hammer the API (each request pins one of
 * the five pooled connections, so they simply queue):
 *
 *   1. Several widgets can point at the SAME endpoint; each used to fire its
 *      own fetch. `inflight` shares one network round-trip per endpoint
 *      between concurrent callers (the shared request is not aborted when one
 *      consumer unmounts — the payload is small, short-lived, and the other
 *      waiters still need it).
 *   2. Every widget registered its OWN visibilitychange listener, so returning
 *      to the tab refetched all 13+ widgets at once. Visibility refresh now
 *      only fires when this widget's cache is actually stale, and each widget
 *      waits a per-instance stagger before checking, spreading the remaining
 *      work over a short window instead of a single thundering herd.
 */
/**
 * #4108: the coordinator owns deduping *and* batching. Previously this hook
 * kept a second, private `inflight` map and fired a bare `fetch`, so
 * `/api/tenant/dashboard/batch` was never called and a dashboard mount issued
 * one request per widget. The coordinator keeps the same "one round-trip per
 * path" contract in its own map and collapses whitelisted widget paths into a
 * single batched request; non-dashboard endpoints fall back to a direct fetch.
 */
export function dedupedWidgetFetch(endpoint: string): Promise<unknown> {
  return fetchWidgetData(endpoint).then(({ json }) => {
    const body = json as { data?: unknown }
    return body?.data ?? json
  })
}

export function useWidgetData<T = unknown>(
  endpoint: string,
  options?: UseWidgetDataOptions
): DashboardDataState<T> & { refresh: () => void } {
  const [state, setState] = useState<DashboardDataState<T>>({
    data: null, loading: true, error: null, stale: false, lastUpdatedAt: null,
  })

  const cacheKey = `dash_widget_${endpoint}`
  const ttl = options?.ttl ?? 300_000
  const abortRef = useRef<AbortController | null>(null)

  const doFetch = useCallback(async (isBackground = false) => {
    abortRef.current?.abort()
    const abort = new AbortController()
    abortRef.current = abort

    let showedCache = false

    try {
      const cached = sessionStorage.getItem(cacheKey)
      if (cached) {
        const { data, timestamp } = JSON.parse(cached) as { data: T; timestamp: number }
        if (Date.now() - timestamp < ttl) {
          // #2872: `error` is deliberately NOT cleared here. This branch paints a
          // payload that was read successfully, but it says nothing about the
          // refresh about to run on top of it — if that refresh fails again, the
          // refusal the tile already reported is still the truth, and blanking it
          // for the length of every round-trip would make the caveat blink once
          // per interval. The success below is what clears it.
          setState(prev => ({
            ...prev, data, loading: false, stale: false, lastUpdatedAt: timestamp,
          }))
          showedCache = true
        }
      }
    } catch (e) { clientLogWarn('use-widget-data:cache-read', 'cached widget payload unreadable', e); }

    if (abort.signal.aborted) return

    if (!isBackground && !showedCache) {
      setState(prev => ({ ...prev, loading: true }))
    } else if (showedCache) {
      setState(prev => ({ ...prev, stale: true }))
    }

    try {
      // #1993: shared round-trip per endpoint instead of one fetch per widget.
      const payload = await dedupedWidgetFetch(endpoint)
      // One clock reading for this successful fetch, shared with the cache entry so
      // the payload the tile paints and the `lastUpdatedAt` the caveat quotes cannot
      // drift apart.
      const readAt = Date.now()

      try {
        sessionStorage.setItem(cacheKey, JSON.stringify({
          data: payload, timestamp: readAt,
        }))
      } catch (e) { clientLogWarn('use-widget-data:cache-write', 'widget cache write failed', e); }

      if (!abort.signal.aborted) {
        setState({
          data: payload as T, loading: false, error: null, stale: false,
          lastUpdatedAt: readAt,
        })
      }
    } catch (err) {
      if (abort.signal.aborted) return
      const message = (err as Error).message
      if (!isBackground) {
        setState(prev => ({ ...prev, error: message, loading: false }))
        return
      }
      // #2872: this used to be `if (!isBackground) { …record… }` with no `else`, so
      // a BACKGROUND failure was dropped on the floor — `error` stayed `null` and
      // `data` stayed whatever the last successful read had returned, and the tile
      // went on reporting those figures as though nothing had happened. Background is
      // the normal path on a live dashboard, not a rare one: `setInterval(() =>
      // doFetch(true), ttl)` runs on every registered widget's own `refreshInterval`
      // (twice a minute for `stats-contacts`), and the #1993 visibility handler calls
      // `doFetch(true)` too. Record the refusal; leave `data` alone, because what is
      // on screen really is the last read. `loading` is left alone as well — a tick
      // that failed after the payload landed is not a load, and flipping it would
      // swap the tile's caveat for a skeleton over a screen the user is reading.
      setState(prev => ({ ...prev, error: message, stale: true }))
    }
  }, [endpoint, cacheKey, ttl])

  useEffect(() => {
    if (options?.enabled === false) return
    doFetch(false)
    const interval = setInterval(() => doFetch(true), ttl)

    // #1993: returning to the tab must not refetch every widget at once.
    // Each widget waits a short per-instance stagger and skips the fetch
    // entirely when its cached payload is still within TTL.
    const stagger = Math.floor(Math.random() * 1500)
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return
      const t = setTimeout(() => {
        timers.delete(t)
        let fresh = false
        try {
          const cached = sessionStorage.getItem(cacheKey)
          if (cached) {
            const { timestamp } = JSON.parse(cached) as { timestamp: number }
            fresh = Date.now() - timestamp < ttl
          }
        } catch { fresh = false }
        if (!fresh) doFetch(true)
      }, stagger)
      timers.add(t)
    }
    // #4108: one document listener shared by every widget instead of 13+.
    const unsubscribeVisibility = onTabVisible(onVisibility)

    return () => {
      clearInterval(interval)
      unsubscribeVisibility()
      for (const t of timers) clearTimeout(t)
      abortRef.current?.abort()
    }
  }, [doFetch, options?.enabled, ttl, cacheKey])

  const refresh = useCallback(() => doFetch(false), [doFetch])

  return { ...state, refresh }
}
