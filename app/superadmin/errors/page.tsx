/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { AlertTriangle, CheckCheck, RefreshCw, X, ChevronDown, ChevronRight, Search, Book, Copy, Check } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { cn, formatRelativeTime } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { GitHubReportingBar, ErrorGitHubButton } from '@/components/superadmin/error-github-panel';
import toast from 'react-hot-toast';

interface ErrorData {
  id: string;
  level: string;
  code?: string;
  message: string;
  created_at: string;
  resolved: boolean;
  stack?: string;
  context?: Record<string, unknown>;
  tenant_name?: string;
  fingerprint?: string;
  github_issue_url?: string | null;
}

interface ErrorsApiData {
  /** Absent when the server could not read the counters. */
  summary?: {
    fatal_unresolved?: number;
    error_unresolved?: number;
    warn_unresolved?: number;
    /** Unresolved entries from the last 24 hours — what the level cards show. */
    fatal_recent?: number;
    error_recent?: number;
    warn_recent?: number;
    last_hour?: number;
    last_day?: number;
  };
  errors: ErrorData[];
}

const LEVEL_CFG: Record<string,{badge:string;dot:string;label:string;desc:string}> = {
  fatal: { badge:'bg-red-500/20 text-red-400', dot:'bg-red-500', label:'FATAL', desc:'App crash or unrecoverable error — needs immediate attention' },
  error: { badge:'bg-orange-500/20 text-orange-400', dot:'bg-orange-500', label:'ERROR', desc:'Operation failed — API/db/network error' },
  warning: { badge:'bg-amber-500/20 text-amber-400', dot:'bg-amber-400', label:'WARN',  desc:'Unexpected condition — non-critical, auto-recoverable' },
  info:  { badge:'bg-blue-500/20 text-blue-400', dot:'bg-blue-400', label:'INFO',  desc:'Diagnostic event — no action needed' },
};

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button onClick={copy} className="flex items-center gap-1 text-[10px] text-muted-foreground/50 hover:text-muted-foreground transition-colors">
      {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

export default function ErrorsPage() {
  const queryClient = useQueryClient();
  const [level, setLevel]   = useState('');
  const [resolved, setResolved] = useState('false');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string|null>(null);
  // The API caps a page at 200 rows; the list used to stay at its default 50
  // with no hint that anything was cut off.
  const [limit, setLimit] = useState(50);

  // #1328: TanStack Query replaces fetch + useEffect + useState.
  const queryParams = new URLSearchParams({ resolved });
  if (level) queryParams.set('level', level);
  // Keep the default URL byte-identical for the first page.
  if (limit > 50) queryParams.set('limit', String(limit));
  const queryKey = ['superadmin', 'errors', resolved, level, limit] as const;
  // #4513: the URL is inline in the call so the contract-shape guard can map
  // this read to its route instead of pinning the page in the ledger.
  const { data, isLoading, error, refetch } = useApiQuery<ErrorsApiData>(queryKey, `/api/superadmin/errors?${queryParams}`, { retry: false });
  const loading = isLoading;
  const fetchError = error
    ? ((error.info as { error?: string } | undefined)?.error || error.message || 'Failed to load errors')
    : null;
  // #2872: this page had the failure branch (a `fetchError ?` block below) and no third state, and
  // its five summary cards read `s.fatal_unresolved ?? 0` with **no guard at all** — so a queue the
  // server refused was reported as five firm zeros, the opposite lie to the one #2829 removed. The
  // cards are keyed to the outage now, and a refused *refresh* keeps the rows, keeps the counts, and
  // says which is behind. Resolve All follows #2872's first rule: a read that failed must not drive
  // the one control that mass-marks resolved errors the page cannot currently see.
  const failed = Boolean(fetchError) && !data;
  const stale = Boolean(fetchError) && Boolean(data);
  // A refusal and a failed counter read are both "unread": rendering either
  // as a firm 0 is the lie #2872 removed from the level cards. The route omits
  // `summary` when the count read failed, so its absence is the signal.
  const summaryUnread = failed || (Boolean(data) && !data?.summary);
  const reason = fetchError || 'no response from the server';
  // Which queue was asked for, so a failure names the queue it could not read.
  const scope = resolved === 'false' ? 'unresolved errors' : resolved === 'true' ? 'resolved errors' : 'errors';

  const resolveMutation = useMutation({
    mutationFn: async ({ id, ids, resolveAll, lvl }: { id?: string; ids?: string[]; resolveAll?: boolean; lvl?: string }) => {
      // #3408: canonical client throws on a refused resolve with the server's message.
      await fetchJsonOrThrow('/api/superadmin/errors', {
        method:'PATCH', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ id, ids, resolveAll, level: lvl }),
      });
      return !!resolveAll;
    },
    onSuccess: (wasResolveAll) => {
      toast.success(wasResolveAll ? 'All resolved' : 'Marked resolved');
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (err: Error) => toast.error(err.message || 'Failed to resolve'),
  });
  const resolving = resolveMutation.isPending ? (resolveMutation.variables?.id ?? null) : null;
  const resolve = (opts: { id?: string; ids?: string[]; resolveAll?: boolean; lvl?: string }) => resolveMutation.mutate(opts);

  const s = data?.summary ?? {};
  // Search the fields the row shows, not only the message: the context/source
  // strings are what identify the failing route or cron ("onboarding PATCH"),
  // and they used to be unsearchable even though they render on the row.
  const q = search.trim().toLowerCase();
  const errors = (data?.errors ?? []).filter((e) =>
    !q
    || e.message?.toLowerCase()?.includes(q)
    || e.code?.toLowerCase()?.includes(q)
    || String(e.context?.['context'] ?? '').toLowerCase().includes(q)
    || String(e.context?.['source'] ?? '').toLowerCase().includes(q)
  );
  const hasUnreported = errors.some((e) => !e.resolved && !e.github_issue_url);
  // One row per fingerprint: the same error retried 40 times is one problem,
  // not 40. The list is newest-first, so the first row of a group is the latest
  // occurrence, and `ids` carries every loaded occurrence for the resolve.
  const groups = (() => {
    const byFingerprint = new Map<string, { error: ErrorData; ids: string[] }>();
    for (const e of errors) {
      const key = e.fingerprint ?? e.id;
      const existing = byFingerprint.get(key);
      if (existing) existing.ids.push(e.id);
      else byFingerprint.set(key, { error: e, ids: [e.id] });
    }
    return [...byFingerprint.values()];
  })();

  return (
    <div className="space-y-5 max-w-6xl">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-lg font-bold text-foreground flex items-center gap-2"><AlertTriangle className="w-5 h-5 text-red-400"/>Error Logs</h1>
          <p className="text-xs text-muted-foreground">Application errors, API failures, and exceptions</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => refetch()} aria-label="Refresh error logs" className="p-2 rounded-lg border border-border text-muted-foreground hover:text-foreground transition-colors"><RefreshCw className="w-3.5 h-3.5"/></button>
          {/* Search is client-side only, so the server cannot resolve just the
              matches. Hide the mass-resolve action rather than let it mark rows
              the operator cannot see (same rule as a failed read). */}
          {resolved==='false' && !failed && !search && (
            <button onClick={() => {
              // The PATCH route resolves by level when one is given; before
              // this, Resolve All ignored the active filter and mass-resolved
              // every level while the list showed only one.
              const scope = level ? `all unresolved ${LEVEL_CFG[level]?.label ?? level} errors` : 'all unresolved errors';
              confirmThen(`Mark ${scope} as resolved?`, () => resolve({ resolveAll: true, lvl: level || undefined }));
            }}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/30 text-emerald-400 text-xs font-medium hover:bg-emerald-600/30 transition-colors">
              <CheckCheck className="w-3.5 h-3.5"/>Resolve All
            </button>
          )}
        </div>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          // The three level cards are scoped to the same 24-hour window as
          // last_day. They used to count the all-time unresolved backlog, so a
          // resolved incident from months ago still read as a current error.
          { label:'Fatal', desc:LEVEL_CFG['fatal']?.desc ?? '', value:summaryUnread?'—':s.fatal_recent??0, color:'text-red-400', bg:'bg-red-500/10', filter:'fatal' },
          { label:'Error', desc:LEVEL_CFG['error']?.desc ?? '', value:summaryUnread?'—':s.error_recent??0, color:'text-orange-400', bg:'bg-orange-500/10', filter:'error' },
          { label:'Warn', desc:LEVEL_CFG['warning']?.desc ?? '', value:summaryUnread?'—':s.warn_recent??0, color:'text-amber-400', bg:'bg-amber-500/10', filter:'warning' },
          { label:'Last hour', desc:'All entries in the last 60 minutes, resolved or not', value:summaryUnread?'—':s.last_hour??0, color:'text-muted-foreground', bg:'bg-muted/30', filter:'' },
          { label:'Last 24h', desc:'All entries in the last 24 hours, resolved or not', value:summaryUnread?'—':s.last_day??0, color:'text-muted-foreground', bg:'bg-muted/30', filter:'' },
        ].map(m => (
          <button key={m.label} disabled={!m.filter} onClick={()=>m.filter&&setLevel(level===m.filter?'':m.filter)}
            className={cn('rounded-xl border border-border p-3 text-left transition-all',m.bg,m.filter&&level===m.filter&&'border-primary/30',!m.filter&&'cursor-default')}
            title={m.desc}>
            <p className="text-xs text-muted-foreground">{m.label}</p>
            <p className={cn('text-xl font-bold mt-0.5',m.color)}>{m.value}</p>
          </button>
        ))}
      </div>
      <p className="text-[10px] text-muted-foreground/60 -mt-2">
        Fatal / Error / Warn: unresolved entries from the last 24 hours. Last hour / Last 24h: every entry in that window, resolved or not.
      </p>

      {/* Filters */}
      <div className="flex gap-3 flex-wrap items-center">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground/50"/>
          <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search errors..."
            className="w-full pl-9 pr-4 py-2 rounded-xl border border-border bg-muted/30 text-sm text-foreground placeholder-muted-foreground focus:outline-none focus:border-violet-500"/>
        </div>
        <div className="flex rounded-xl border border-border overflow-hidden">
          {[['false','Unresolved'],['true','Resolved'],['','All']].map(([v,l]) => (
            <button key={v} onClick={()=>setResolved(v as string)}
              className={cn('px-3 py-2 text-xs font-medium transition-colors',resolved===v?'bg-muted text-foreground':'text-muted-foreground hover:text-foreground')}>{l}</button>
          ))}
        </div>
        {level && <button onClick={()=>setLevel('')} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border text-xs text-muted-foreground hover:text-foreground"><X className="w-3 h-3"/>Clear filter</button>}
        <Link href="/superadmin/docs" className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border text-xs text-muted-foreground hover:text-foreground transition-colors ml-auto">
          <Book className="w-3 h-3" /> DB Security Guide
        </Link>
      </div>

      {/* GitHub Issue Reporting */}
      <GitHubReportingBar
        failed={failed}
        hasUnreported={hasUnreported}
        levelFilter={level}
        onRefresh={() => { queryClient.invalidateQueries({ queryKey }); }}
      />

      {/* Errors list */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        {stale && (
          <InlineErrorState
            message={`Could not refresh the ${scope}, so the list below is the last read: ${reason}. New errors logged since then are not on screen, and the counts above are from that same read.`}
            onRetry={refetch}
          />
        )}
        {loading ? <p className="text-muted-foreground text-sm p-6 text-center">Loading...</p>
        : failed ? (
          <InlineErrorState message={`Failed to load the ${scope}: ${reason}`} onRetry={refetch} />
        ) : errors.length === 0 ? (
          search ? (
            // A search miss is not an empty queue: the rows may exist outside
            // the loaded page or simply not match. "System is clean" here was
            // the same lie #2872 removed from the counters.
            <div className="text-center py-12">
              <Search className="w-10 h-10 text-muted-foreground/30 mx-auto mb-3"/>
              <p className="text-muted-foreground text-sm">No errors match “{search}”.</p>
              <p className="text-xs text-muted-foreground/50 mt-1">This does not mean the queue is empty.</p>
              <button onClick={()=>setSearch('')} className="mt-3 text-xs text-primary hover:underline">Clear search</button>
            </div>
          ) : (
            <div className="text-center py-12">
              <CheckCheck className="w-10 h-10 text-emerald-500/40 mx-auto mb-3"/>
              <p className="text-muted-foreground text-sm">{resolved==='true'?'No resolved errors':'No unresolved errors — system is clean ✓'}</p>
            </div>
          )
        ) : (
          <div className="divide-y divide-border/50">
            {groups.map(({ error: e, ids }) => {
              const cfg = LEVEL_CFG[e.level] || LEVEL_CFG['info'];
              if (!cfg) return null;
              const isExpanded = expanded === e.id;
              return (
                <div key={e.fingerprint ?? e.id} className="hover:bg-muted/20 transition-colors">
                  <div className="flex items-start gap-3 px-5 py-3.5 cursor-pointer" onClick={()=>setExpanded(isExpanded?null:e.id)}>
                    <div className={cn('w-3 h-3 rounded-full mt-1 shrink-0', cfg.dot)} title={cfg.desc}/>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={cn('text-xs font-bold px-2 py-0.5 rounded-full uppercase tracking-wide', cfg.badge)} title={cfg.desc}>{cfg.label}</span>
                        {e.code && <span className="text-[10px] font-mono text-muted-foreground/50">{e.code}</span>}
                        {e.tenant_name && <span className="text-[10px] text-muted-foreground/40">{e.tenant_name}</span>}
                        {ids.length > 1 && (
                          <span className="text-[10px] font-semibold text-muted-foreground bg-muted/60 px-1.5 py-0.5 rounded-full" title={`${ids.length} occurrences grouped in this view`}>×{ids.length}</span>
                        )}
                        {e.resolved && <span className="text-[10px] bg-emerald-500/15 text-emerald-400 px-1.5 py-0.5 rounded-full">Resolved</span>}
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5 font-mono">{cfg.desc}</p>
                      <p className="text-sm text-foreground/70 mt-0.5 truncate">{e.message}</p>
                      <p className="text-xs text-muted-foreground/50 mt-0.5">{formatRelativeTime(e.created_at)}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <ErrorGitHubButton
                        errorId={e.id}
                        githubIssueUrl={e.github_issue_url ?? (typeof e.context?.['githubIssueUrl'] === 'string' ? e.context['githubIssueUrl'] : null)}
                        onReported={() => { queryClient.invalidateQueries({ queryKey }); }}
                      />
                      {!e.resolved && (
                        <button onClick={ev=>{ev.stopPropagation();resolve({ id: e.id, ids });}} disabled={resolving===e.id}
                          title={ids.length > 1 ? `Resolve all ${ids.length} occurrences in this view` : 'Resolve this error'}
                          className="px-2.5 py-1 rounded-lg border border-emerald-500/20 text-[10px] text-emerald-400 hover:bg-emerald-500/10 transition-colors disabled:opacity-40">
                          {resolving===e.id?'...':ids.length > 1 ? `Resolve ×${ids.length}` : 'Resolve'}
                        </button>
                      )}
                      <button type="button" aria-expanded={isExpanded} aria-label={`Toggle error details: ${e.message}`} onClick={(ev)=>{ev.stopPropagation();setExpanded(isExpanded?null:e.id);}} className="shrink-0 p-1 -m-1 rounded text-muted-foreground/40 hover:text-foreground">
                        {isExpanded ? <ChevronDown className="w-4 h-4"/> : <ChevronRight className="w-4 h-4"/>}
                      </button>
                    </div>
                  </div>
                  {isExpanded && (
                    <div className="px-5 pb-4 space-y-3">
                      {/* Source / Request metadata */}
                      {(() => {
                        const ctx = (e.context || {}) as Record<string, string | undefined>;
                        const source = ctx.source || ctx.context;
                        const method = ctx.requestMethod;
                        const url = ctx.requestUrl;
                        if (!source && !method && !url) return null;
                        return (
                          <div className="flex flex-wrap gap-2">
                            {source && <span className="text-[10px] font-mono text-cyan-400/70 bg-cyan-500/5 rounded-md px-2 py-1">source: {String(source)}</span>}
                            {method && <span className="text-[10px] font-mono text-violet-400/70 bg-violet-500/5 rounded-md px-2 py-1">{String(method)}</span>}
                            {url && <span className="text-[10px] font-mono text-muted-foreground bg-muted/50 rounded-md px-2 py-1 truncate max-w-[400px]">{String(url)}</span>}
                          </div>
                        );
                      })()}

                      {e.stack && (
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wide">Stack Trace</p>
                            <CopyButton text={e.stack} />
                          </div>
                          <pre className="text-[10px] font-mono text-red-400/70 bg-red-500/5 rounded-lg p-3 overflow-x-auto whitespace-pre-wrap">{e.stack}</pre>
                        </div>
                      )}
                      {e.context && Object.keys(e.context).length > 0 && (
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wide">Context</p>
                            <CopyButton text={JSON.stringify(e.context, null, 2)} />
                          </div>
                          <pre className="text-[10px] font-mono text-muted-foreground bg-muted/50 rounded-lg p-3 overflow-x-auto">{JSON.stringify(e.context, null, 2)}</pre>
                        </div>
                      )}
                      {!e.stack && (!e.context || Object.keys(e.context).length === 0) && (
                        <p className="text-[10px] text-muted-foreground/40 italic">No additional details available for this error.</p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!loading && !failed && !search && errors.length >= limit && (
          <div className="px-5 py-3 border-t border-border/50 text-center">
            {limit < 200 ? (
              <button onClick={()=>setLimit(l=>Math.min(l+50,200))} className="text-xs text-primary hover:underline">
                Load 50 more (showing the newest {limit})
              </button>
            ) : (
              <p className="text-[10px] text-muted-foreground/60">Showing the newest 200 entries (the API maximum). Older entries remain in the database.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
