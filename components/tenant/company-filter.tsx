/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { X, Building2 } from 'lucide-react';
import { fetchJsonSafe } from '@/lib/fetch-json';
import { isUuid } from '@/lib/id';

/**
 * `?company_id=` on the tasks, tickets and quotes lists (UX audit, company
 * related records). The company page's "View all" links here; the list APIs
 * already narrow by `company_id` (the company's own rows plus its contacts'
 * and, for tasks, its deals'), so each list only has to pass it on and say
 * that it is filtered.
 *
 * The param is read from window.location after mount (like
 * useOpenCreateParam) so the pages need no Suspense boundary and the server
 * render matches the first client render. `ready` turns true once the URL has
 * been read; a list should not fetch before then, or it would read the
 * unfiltered list first. A value that is not a uuid is ignored (the API would
 * answer it with a 400).
 */

export const COMPANY_FILTER_PARAM = 'company_id';

export function companyIdFromSearch(search: string): string | null {
  const v = new URLSearchParams(search).get(COMPANY_FILTER_PARAM);
  return v && isUuid(v) ? v : null;
}

/** `search` without `company_id`, keeping every other param. */
export function searchWithoutCompany(search: string): string {
  const p = new URLSearchParams(search);
  p.delete(COMPANY_FILTER_PARAM);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export interface CompanyFilter {
  companyId: string | null;
  /** The URL has been read; until then the list should not fetch. */
  ready: boolean;
  /** The company's name, or null while loading or when it cannot be read. */
  name: string | null;
  /** Drop the filter and strip it from the URL. */
  clear: () => void;
}

export function useCompanyFilter(): CompanyFilter {
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setCompanyId(companyIdFromSearch(window.location.search));
    setReady(true);
  }, []);

  // The name is a label only: a failed read (no companies.view, deleted) keeps the
  // filter and shows a neutral label. Plain fetch, so lists outside a QueryClient work.
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    setName(null);
    if (!companyId) return;
    let live = true;
    void fetchJsonSafe<{ data?: { name?: string | null } }>(`/api/tenant/companies/${companyId}`).then((r) => {
      if (live && r.status === 'ok') setName(r.data.data?.name ?? null);
    });
    return () => { live = false; };
  }, [companyId]);

  const clear = useCallback(() => {
    setCompanyId(null);
    const { pathname, search, hash } = window.location;
    window.history.replaceState(window.history.state, '', pathname + searchWithoutCompany(search) + hash);
  }, []);

  return { companyId, ready, name, clear };
}

/** "Company: Acme ×" above a filtered list. Renders nothing without a filter. */
export function CompanyFilterChip({ filter }: { filter: CompanyFilter }) {
  if (!filter.companyId) return null;
  const label = filter.name ?? 'selected company';
  return (
    <div className="flex items-center gap-2" data-testid="company-filter-chip">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-accent/40 py-1 pl-3 pr-1 text-xs font-medium">
        <Building2 className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
        <span>Company: {label}</span>
        <button
          type="button"
          onClick={filter.clear}
          aria-label={`Remove company filter: ${label}`}
          className="rounded-full p-0.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}
