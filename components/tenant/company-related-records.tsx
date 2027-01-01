/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { fetchJsonSafe } from '@/lib/fetch-json';
import { formatDate } from '@/lib/utils';

// UX audit (company related records): a company page showed its leads,
// contacts and deals but none of the account's tasks, tickets or quotes. Each
// section reads the existing list API with `company_id`, so the API's own
// tenant scope, permission, module and owner checks apply unchanged. The
// server page decides which sections to render (module + view permission).

export type RelatedKind = 'tasks' | 'tickets' | 'quotes';

export const RELATED_LIMIT = 5;

interface RelatedDef {
  title: string;
  api: string;
  listHref: string;
  addHref: string;
  addLabel: string;
  empty: string;
}

export const RELATED_DEFS: Record<RelatedKind, RelatedDef> = {
  tasks: { title: 'Tasks', api: '/api/tenant/tasks', listHref: '/tenant/tasks', addHref: '/tenant/tasks?action=create', addLabel: 'Add task', empty: 'No tasks for this company' },
  tickets: { title: 'Tickets', api: '/api/tenant/tickets', listHref: '/tenant/tickets', addHref: '/tenant/tickets?action=create', addLabel: 'Add ticket', empty: 'No tickets for this company' },
  quotes: { title: 'Quotes', api: '/api/tenant/quotes', listHref: '/tenant/quotes', addHref: '/tenant/quotes?new=1', addLabel: 'Add quote', empty: 'No quotes for this company' },
};

export interface RelatedRow {
  id: string;
  title: string;
  meta: string | null;
  badge: string | null;
  href: string;
}

export function relatedUrl(kind: RelatedKind, companyId: string): string {
  const params = new URLSearchParams({ company_id: companyId, limit: String(RELATED_LIMIT) });
  return `${RELATED_DEFS[kind].api}?${params}`;
}

type Payload = { data?: unknown[]; quotes?: unknown[]; total?: number };
type Raw = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

/** Turns a list-API response into at most RELATED_LIMIT rows plus the total. */
export function toRelatedRows(kind: RelatedKind, payload: Payload): { rows: RelatedRow[]; total: number } {
  const list = ((kind === 'quotes' ? payload.quotes : payload.data) ?? []) as Raw[];
  const rows = list.slice(0, RELATED_LIMIT).map((r): RelatedRow => {
    const id = String(r.id);
    if (kind === 'tasks') {
      const due = str(r.due_date);
      return { id, title: str(r.title) ?? 'Untitled task', meta: due ? `Due ${formatDate(due)}` : null, badge: r.completed ? 'completed' : str(r.status), href: `/tenant/tasks/${id}` };
    }
    if (kind === 'tickets') {
      const created = str(r.createdAt);
      return { id, title: str(r.subject) ?? 'Untitled ticket', meta: created ? `Opened ${formatDate(created)}` : null, badge: str(r.status), href: `/tenant/tickets/${id}` };
    }
    const num = str(r.quoteNumber);
    return { id, title: str(r.title) ?? 'Untitled quote', meta: num, badge: str(r.status), href: `/tenant/quotes/${id}` };
  });
  return { rows, total: typeof payload.total === 'number' ? payload.total : list.length };
}

type SectionState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ok'; rows: RelatedRow[]; total: number };

function RelatedSection({ kind, companyId, canAdd }: { kind: RelatedKind; companyId: string; canAdd: boolean }) {
  const def = RELATED_DEFS[kind];
  const [state, setState] = useState<SectionState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    void fetchJsonSafe<Payload>(relatedUrl(kind, companyId), { signal: ctrl.signal }).then((res) => {
      if (res.status === 'aborted') return;
      // #3408: a failed read is reported as a failure, never as "no records".
      if (res.status === 'error') setState({ status: 'error', message: res.message });
      else setState({ status: 'ok', ...toRelatedRows(kind, res.data) });
    });
    return () => ctrl.abort();
  }, [kind, companyId, attempt]);

  return (
    <div className="admin-card overflow-hidden" data-testid={`company-related-${kind}`}>
      <div className="px-5 py-3 border-b border-border flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">
          {def.title}{state.status === 'ok' && ` (${state.total})`}
        </h2>
        <div className="flex items-center gap-3">
          {canAdd && (
            <Link href={def.addHref} className="flex items-center gap-1 text-xs text-violet-600 hover:underline">
              <Plus className="w-3 h-3" />{def.addLabel}
            </Link>
          )}
          <Link href={`${def.listHref}?company_id=${encodeURIComponent(companyId)}`} className="text-xs text-muted-foreground hover:text-violet-600 hover:underline">View all</Link>
        </div>
      </div>
      {state.status === 'loading' ? (
        <p className="px-5 py-6 text-sm text-muted-foreground text-center">Loading…</p>
      ) : state.status === 'error' ? (
        <div role="alert" className="px-5 py-6 text-sm text-amber-700 dark:text-amber-300 flex flex-col items-center gap-2">
          <span>{def.title} could not be loaded.</span>
          <button type="button" onClick={() => { setState({ status: 'loading' }); setAttempt((n) => n + 1); }} className="text-xs text-violet-600 hover:underline">Retry</button>
        </div>
      ) : !state.rows.length ? (
        <p className="px-5 py-6 text-sm text-muted-foreground text-center">{def.empty}</p>
      ) : (
        <div className="divide-y divide-border">
          {state.rows.map((r) => (
            <Link key={r.id} href={r.href} className="flex items-center gap-3 px-5 py-3 hover:bg-accent/30 transition-colors">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{r.title}</p>
                {r.meta && <p className="text-xs text-muted-foreground">{r.meta}</p>}
              </div>
              {r.badge && (
                <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full capitalize bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 shrink-0">
                  {r.badge.replace(/_/g, ' ')}
                </span>
              )}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export default function CompanyRelatedRecords({ companyId, sections }: {
  companyId: string;
  /** Only the kinds the viewer may see; the value says whether they may create one. */
  sections: Partial<Record<RelatedKind, { canAdd: boolean }>>;
}) {
  const kinds = (Object.keys(RELATED_DEFS) as RelatedKind[]).filter((k) => sections[k]);
  if (!kinds.length) return null;
  return (
    <>
      {kinds.map((k) => <RelatedSection key={k} kind={k} companyId={companyId} canAdd={!!sections[k]?.canAdd} />)}
    </>
  );
}
