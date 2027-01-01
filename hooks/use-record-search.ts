/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useEffect, useState } from 'react';
import { fetchJsonSafe } from '@/lib/fetch-json';
import { clientLogError } from '@/lib/client-logger';
import { recentRecordUrl, type RecentRecordType } from '@/lib/recent-records';
import type { HeaderSearchResults } from '@/components/tenant/layout/types';
import { toDocumentHits, type DocumentHitType } from '@/lib/search/document-hits';

/** One record hit for the ⌘K palette. */
export interface RecordSearchHit {
  type: RecentRecordType | DocumentHitType;
  id: string;
  label: string;
  /** Secondary line, e.g. email or company. */
  detail?: string;
  url: string;
}

export type RecordSearchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ok'; hits: RecordSearchHit[] };

export const RECORD_SEARCH_MIN_CHARS = 2;
export const RECORD_SEARCH_DEBOUNCE_MS = 250;
/** Rows per record type. The palette shows at most 7 × this many hits. */
export const RECORD_SEARCH_LIMIT = 5;

const name = (first?: string | null, last?: string | null) => [first, last].filter(Boolean).join(' ').trim();

/** Flatten the /api/tenant/search reply into palette hits (tasks are not records here). */
export function toRecordHits(data: HeaderSearchResults): RecordSearchHit[] {
  const hits: RecordSearchHit[] = [];
  const push = (type: RecentRecordType, id: string, label: string, detail?: string | null) => {
    if (!id || !label) return;
    hits.push({ type, id, label, detail: detail || undefined, url: recentRecordUrl(type, id) });
  };
  for (const c of data.contacts ?? []) push('contact', c.id, name(c.first_name, c.last_name) || c.email || '', c.email);
  for (const c of data.companies ?? []) push('company', c.id, c.name ?? '');
  for (const d of data.deals ?? []) push('deal', d.id, d.title ?? '');
  for (const l of data.leads ?? []) push('lead', l.id, name(l.first_name, l.last_name) || l.company_name || '', l.company_name);
  // Tickets, invoices and quotes by number or subject (flow review finding 8).
  hits.push(...toDocumentHits(data));
  return hits;
}

/**
 * Search contacts, companies, deals, leads, tickets, invoices and quotes through the header's search
 * endpoint (GET /api/tenant/search), which applies tenant and owner scoping.
 * Debounced, ignores queries shorter than {@link RECORD_SEARCH_MIN_CHARS}
 * characters, and aborts the in-flight request when the query changes or the
 * palette closes. Results are held in memory only.
 */
export function useRecordSearch(query: string): RecordSearchState {
  const [state, setState] = useState<RecordSearchState>({ status: 'idle' });
  const q = query.trim();

  useEffect(() => {
    if (q.length < RECORD_SEARCH_MIN_CHARS) {
      setState({ status: 'idle' });
      return;
    }
    setState({ status: 'loading' });
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const result = await fetchJsonSafe<HeaderSearchResults>(
        `/api/tenant/search?q=${encodeURIComponent(q)}&limit=${RECORD_SEARCH_LIMIT}`,
        { signal: controller.signal },
      );
      if (result.status === 'aborted' || controller.signal.aborted) return;
      if (result.status === 'error') {
        clientLogError('command-palette:search', new Error(result.message));
        setState({ status: 'error', message: result.message });
        return;
      }
      setState({ status: 'ok', hits: toRecordHits(result.data) });
    }, RECORD_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q]);

  return state;
}
