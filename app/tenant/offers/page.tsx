/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useHydratedNow } from '@/hooks/use-hydrated-now';
import { useState, useMemo } from 'react';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import Link from 'next/link';
import {
  FileText, Send, Eye, CheckCircle2, XCircle, Clock, Search,
  ChevronLeft, ChevronRight, RefreshCw, Plus,
} from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import { DEFAULT_CURRENCY, normalizeCurrencyCode } from '@/lib/currency';

type OfferRow = {
  id: string;
  quote_number: string | null;
  title: string;
  status: string;
  total_amount: string | number;
  expires_at: string | null;
  sent_at: string | null;
  accepted_at: string | null;
  declined_at: string | null;
  contact_id: string | null;
  contact_name: string;
  contact_email: string | null;
  created_at: string;
  public_token: string | null;
  sent_to_email: string | null;
  viewed_count: number;
  currency?: string;
};

type Resp = {
  offers: OfferRow[];
  pagination: { page: number; pageSize: number; total: number; pageCount: number };
  /** amount: offers in the workspace currency only; other_currency_count: the rest (#5402). */
  summary: Record<string, { count: number; amount: number; other_currency_count?: number }>;
  currency?: string;
};

const STATUSES: { id: string; label: string; icon: typeof FileText; tone: string }[] = [
  { id: '',          label: 'All',       icon: FileText,    tone: 'bg-muted text-foreground' },
  { id: 'draft',     label: 'Draft',     icon: FileText,    tone: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' },
  { id: 'sent',      label: 'Sent',      icon: Send,        tone: 'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300' },
  { id: 'viewed',    label: 'Viewed',    icon: Eye,         tone: 'bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300' },
  { id: 'accepted',  label: 'Accepted',  icon: CheckCircle2,tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' },
  { id: 'declined',  label: 'Declined',  icon: XCircle,     tone: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300' },
  { id: 'expired',   label: 'Expired',   icon: Clock,       tone: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300' },
];

// #5402: amounts render in the offer's own currency (the API sends it per row).
// The summary cards total only the workspace-currency offers; see summaryHint.
function fmtCurrency(amt: string | number, currency: string | null | undefined): string {
  const parsed = typeof amt === 'string' ? parseFloat(amt) : amt;
  const n = Number.isFinite(parsed) ? parsed : 0;
  const code = normalizeCurrencyCode(currency) ?? DEFAULT_CURRENCY;
  return n.toLocaleString('en-US', { style: 'currency', currency: code, maximumFractionDigits: 0 });
}

/** A summary card's money line: the workspace-currency total, plus how many offers it leaves out. */
function summaryHint(amount: number, otherCount: number, currency: string | null | undefined): string {
  const total = fmtCurrency(amount, currency);
  if (otherCount <= 0) return total;
  return `${total} + ${otherCount} ${otherCount === 1 ? 'offer in another currency' : 'offers in other currencies'}`;
}

function fmtRelative(iso: string | null, now: number | null): string {
  if (!iso || now === null) return '—';
  const ms = now - new Date(iso).getTime();
  if (ms < 60_000) return `${Math.round(ms / 1000)}s ago`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m ago`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h ago`;
  return `${Math.round(ms / 86_400_000)}d ago`;
}

export default function OffersListPage() {
  const now = useHydratedNow();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    p.set('page', String(page));
    p.set('pageSize', '25');
    if (statusFilter) p.set('status', statusFilter);
    return p.toString();
  }, [page, statusFilter]);

  // #1328: list via TanStack Query (was raw fetch + useEffect). page/status are
  // part of the key so paging/filtering refetch and cache per view. The Refresh
  // button reuses the query's refetch().
  const { data, isLoading: loading, error: queryError, refetch, isFetching } = useApiQuery<Resp>(
    ['tenant', 'offers', qs],
    `/api/tenant/offers?${qs}`,
  );
  // #2872: one flag was answering two different questions. TanStack Query keeps `data`
  // when a revalidation of a view that already answered fails — and page/status are in the
  // key, so the Refresh button, a page step and a pill click all revalidate — while the
  // rows at the bottom map `filteredOffers` ungated. A refused refresh therefore showed
  // the offers and told the operator, in the same screen, that they could not be loaded.
  // The other half is worse: after a read that never answered, `data?.summary` is `{}`,
  // so the four money cards printed 0 / $0 and every status pill printed a count of 0
  // above an outage banner. #2829 pinned that discipline for invoices, orders, contracts
  // and subscriptions; offers was not in that block because its figures come from the
  // server's `summary` rather than from the rendered array, so the sweep never reached it.
  const failed = Boolean(queryError) && !data;
  const stale = Boolean(queryError) && Boolean(data);
  const reason = queryError?.message || 'no response from the server';
  const error = failed ? `Failed to load offers: ${reason}` : null;
  const load = () => refetch();

  const filteredOffers = useMemo(() => {
    if (!data) return [];
    if (!search.trim()) return data.offers;
    const q = search.toLowerCase();
    return data.offers.filter(o =>
      o.title.toLowerCase().includes(q) ||
      (o.quote_number ?? '').toLowerCase().includes(q) ||
      (o.contact_name ?? '').toLowerCase().includes(q) ||
      (o.contact_email ?? '').toLowerCase().includes(q)
    );
  }, [data, search]);

  const summary = data?.summary ?? {};
  const hint = (...statuses: string[]) => summaryHint(
    statuses.reduce((sum, st) => sum + (summary[st]?.amount ?? 0), 0),
    statuses.reduce((sum, st) => sum + (summary[st]?.other_currency_count ?? 0), 0),
    data?.currency,
  );

  return (
    <div className="space-y-5 animate-fade-in pb-12">
      <div className="flex items-start gap-4">
        <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shadow-lg shrink-0">
          <FileText className="w-6 h-6 text-white" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-bold">Offers</h1>
          <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
            Customer-facing wrapper around your quotes. Send the buyer a public link and track open / accept / decline.
          </p>
        </div>
        <button
          onClick={() => load()}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border bg-card hover:bg-accent text-sm transition-colors"
        >
          <RefreshCw className={cn('w-3.5 h-3.5', isFetching && 'animate-spin')} />
          Refresh
        </button>
        <Link
          href="/tenant/quotes?new=1"
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          New offer
        </Link>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Stat label="Drafts"     value={failed ? '—' : summary['draft']?.count ?? 0}    hint={failed ? '—' : hint('draft')} />
        <Stat label="Awaiting"   value={failed ? '—' : (summary['sent']?.count ?? 0) + (summary['viewed']?.count ?? 0)} hint={failed ? '—' : hint('sent', 'viewed')} />
        <Stat label="Accepted"   value={failed ? '—' : summary['accepted']?.count ?? 0} hint={failed ? '—' : hint('accepted')} tone="emerald" />
        <Stat label="Declined"   value={failed ? '—' : summary['declined']?.count ?? 0} hint={failed ? '—' : hint('declined')} tone="red" />
      </div>

      {/* Status pills */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-2.5">
        {STATUSES.map(s => {
          const Icon = s.icon;
          const active = statusFilter === s.id;
          // The pill stays clickable after a failed read — it is the way out of the view
          // the operator is stuck in. Only the count it prints is dashed, because a 0 on
          // an unread summary offers a filter whose every choice answers "none".
          const count = failed ? '—' : s.id ? (summary[s.id]?.count ?? 0) : Object.values(summary).reduce((a, b) => a + b.count, 0);
          return (
            <button
              key={s.id || 'all'}
              onClick={() => { setStatusFilter(s.id); setPage(1); }}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
                active ? 'bg-violet-600 text-white' : 'hover:bg-accent'
              )}
            >
              <Icon className="w-3.5 h-3.5" />
              {s.label}
              <span className={cn('text-[11px] px-1.5 py-0.5 rounded font-bold', active ? 'bg-white/20' : 'bg-muted-foreground/10')}>
                {count}
              </span>
            </button>
          );
        })}
        <div className="flex-1" />
        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search title, number, buyer…"
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-card border border-border text-sm focus:outline-none focus:ring-1 focus:ring-violet-500"
          />
        </div>
      </div>

      {stale && (
        // Refused refresh, kept payload. Named by what is actually at risk rather than
        // "some data may be out of date": the buyer accepts on the public-token route
        // (app/api/public/offers/[publicToken]/accept/route.ts), which is outside this
        // page's band entirely, so an accepted offer keeps its Sent badge here until the
        // read comes back.
        <InlineErrorState
          message={`Could not refresh, so the offers, the four figures and the pill counts are the last read: ${reason}. A buyer who accepted or declined on their public link since this was fetched is still listed under its old status, and the money totals are the older ones.`}
          onRetry={load}
        />
      )}

      {error && (
        <InlineErrorState message={error} onRetry={load} />
      )}

      {/* Table */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead className="bg-muted/40 text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">#</th>
                <th className="px-3 py-2 text-left font-semibold">Title</th>
                <th className="px-3 py-2 text-left font-semibold">Buyer</th>
                <th className="px-3 py-2 text-right font-semibold">Amount</th>
                <th className="px-3 py-2 text-left font-semibold">Status</th>
                <th className="px-3 py-2 text-left font-semibold hidden md:table-cell">Sent</th>
                <th className="px-3 py-2 text-center font-semibold hidden md:table-cell">Views</th>
                <th className="px-3 py-2 text-left font-semibold hidden lg:table-cell">Expires</th>
              </tr>
            </thead>
            <tbody>
              {loading && !data && (
                <tr><td colSpan={8} className="px-3 py-12 text-center text-muted-foreground">
                  <FileText className="w-5 h-5 mx-auto mb-2 animate-pulse" />Loading…
                </td></tr>
              )}
              {!loading && !error && filteredOffers.length === 0 && (
                <tr><td colSpan={8} className="px-3 py-12 text-center text-muted-foreground">
                  No offers yet. Create a quote and send it to a buyer.
                </td></tr>
              )}
              {filteredOffers.map(o => (
                <tr key={o.id} className="border-t border-border/50 hover:bg-accent/30 transition-colors">
                  <td className="px-3 py-2 font-mono text-xs text-muted-foreground">
                    {o.quote_number ?? '—'}
                  </td>
                  <td className="px-3 py-2 font-medium">
                    <Link href={`/tenant/offers/${o.id}`} className="hover:text-violet-600 hover:underline">
                      {o.title}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {o.contact_name || o.contact_email || o.sent_to_email || '—'}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums font-semibold">
                    {fmtCurrency(o.total_amount, o.currency)}
                  </td>
                  <td className="px-3 py-2">
                    <StatusBadge status={o.status} />
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap hidden md:table-cell">
                    {fmtRelative(o.sent_at, now)}
                  </td>
                  <td className="px-3 py-2 text-center text-xs tabular-nums hidden md:table-cell">
                    {o.viewed_count ?? 0}
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap hidden lg:table-cell">
                    {o.expires_at ? formatDate(o.expires_at) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {data && data.pagination.total > 0 && (
          <div className="flex items-center justify-between px-3 py-2 border-t border-border/50 text-xs text-muted-foreground">
            <span>Page {data.pagination.page} of {data.pagination.pageCount} · {data.pagination.total} total</span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page <= 1} aria-label="Previous page"
                className="p-1 rounded hover:bg-accent disabled:opacity-30 disabled:cursor-not-allowed"
              ><ChevronLeft className="w-4 h-4" /></button>
              <button
                onClick={() => setPage(p => p + 1)}
                disabled={page >= data.pagination.pageCount} aria-label="Next page"
                className="p-1 rounded hover:bg-accent disabled:opacity-30 disabled:cursor-not-allowed"
              ><ChevronRight className="w-4 h-4" /></button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: number | string; hint?: string; tone?: 'emerald' | 'red' }) {
  const toneClass =
    tone === 'emerald' ? 'text-emerald-700 dark:text-emerald-400' :
    tone === 'red'     ? 'text-red-700 dark:text-red-400' :
                         'text-black dark:text-white';
  return (
    <div className="rounded-xl border-2 border-border/80 bg-card p-4 shadow-sm hover:shadow-md transition-shadow">
      <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">{label}</p>
      <p className={cn('text-3xl font-black mt-1 tabular-nums', toneClass)}>{value}</p>
      {hint && <p className="text-[11px] font-medium text-muted-foreground mt-1 tabular-nums">{hint}</p>}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const cfg = STATUSES.find(s => s.id === status) ?? { label: status, tone: 'bg-muted text-foreground', icon: FileText };
  const Icon = cfg.icon;
  return (
    <span className={cn('inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider', cfg.tone)}>
      <Icon className="w-3 h-3" />
      {cfg.label || status}
    </span>
  );
}
