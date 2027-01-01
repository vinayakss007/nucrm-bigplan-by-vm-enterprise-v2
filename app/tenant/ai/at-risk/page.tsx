/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useApiQuery } from '@/lib/query/client';
import {
  AlertTriangle, Loader2, Search, Filter, ArrowUpRight, 
  MessageSquare, Zap, Target, ExternalLink, RefreshCcw
} from 'lucide-react';
import { cn, formatCurrency } from '@/lib/utils';
import InlineErrorState from '@/components/shared/inline-error-state';
import Link from 'next/link';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import toast from 'react-hot-toast';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

type AtRiskDeal = {
  id: string;
  title: string;
  amount: string;
  stageName: string;
  contactName: string;
  companyName: string;
  atRisk: {
    reasons: string[];
    severity: 'high' | 'medium' | 'low';
    idleDays: number;
    stageDays: number;
    currentSentiment: number;
  };
};

export default function AIAtRiskPage() {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  const [q, setQ] = useState('');
  const [noteDeal, setNoteDeal] = useState<AtRiskDeal | null>(null);
  const [noteText, setNoteText] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);

  const saveNote = async () => {
    const description = noteText.trim();
    if (!noteDeal || !description) return;
    setNoteSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/activities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'note', description, deal_id: noteDeal.id }),
      });
      toast.success('Note added to the deal');
      setNoteDeal(null);
      setNoteText('');
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : 'Failed to add note');
    } finally {
      setNoteSaving(false);
    }
  };

  // #1328: at-risk deals via TanStack Query (was raw fetch + useEffect).
  const { data, isLoading: loading, isFetching, error, refetch } = useApiQuery<{ data?: AtRiskDeal[] }>(
    ['tenant', 'ai', 'at-risk'],
    '/api/tenant/ai/at-risk',
  );
  const deals: AtRiskDeal[] = data?.data ?? [];
  const load = () => refetch();
  // #2872: `error` alone cannot tell "the scan never answered" from "the scan
  // answered and then refused", and TanStack Query keeps `data` through the second.
  // Nothing invalidates this key, so the refusals that reach it are the page's own
  // Refresh button and the remount refetch past the repo-wide 30s `staleTime` — both
  // ordinary. The three counters dashed a pipeline the page was still listing, and the
  // list itself fell through to the outage card.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const filtered = deals.filter(d => 
    d.title.toLowerCase().includes(q.toLowerCase()) || 
    d.contactName.toLowerCase().includes(q.toLowerCase()) ||
    d.companyName?.toLowerCase().includes(q.toLowerCase())
  );

  return (
    <div className="space-y-6 animate-fade-in pb-20">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <AlertTriangle className="w-6 h-6 text-amber-500" />
            At-Risk Deals
          </h1>
          <p className="text-muted-foreground mt-1">
            Proactive identification of stalled or decaying pipeline deals.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button 
            onClick={() => load()}
            className="p-2 hover:bg-muted rounded-lg transition-colors"
            title="Refresh"
          >
            <RefreshCcw className={cn("w-4 h-4", isFetching && "animate-spin")} />
          </button>
          <Link
            href="/tenant/settings/at-risk-rules"
            className="px-4 py-2 bg-secondary text-secondary-foreground rounded-lg text-sm font-medium hover:bg-secondary/80 transition-colors"
          >
            Configure Rules
          </Link>
        </div>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the pipeline below is the last read: ${reason}. A deal that stalled since this was fetched is not in these counts.`}
          onRetry={refetch}
        />
      )}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-card border rounded-2xl p-6 shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-full bg-amber-500/10 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5 text-amber-500" />
            </div>
            <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Total At-Risk</div>
          </div>
          <div className="text-3xl font-bold">{loading ? '...' : failed ? '—' : deals.length}</div>
          <div className="text-xs text-muted-foreground mt-2">
            Deals matching your detection rules
          </div>
        </div>

        <div className="bg-card border rounded-2xl p-6 shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center">
              <Zap className="w-5 h-5 text-destructive" />
            </div>
            <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">High Severity</div>
          </div>
          <div className="text-3xl font-bold text-destructive">
            {loading ? '...' : failed ? '—' : deals.filter(d => d.atRisk.severity === 'high').length}
          </div>
          <div className="text-xs text-muted-foreground mt-2">
            Multiple risk factors detected
          </div>
        </div>

        <div className="bg-card border rounded-2xl p-6 shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
              <Target className="w-5 h-5 text-primary" />
            </div>
            <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Risk Value</div>
          </div>
          <div className="text-3xl font-bold">
            {loading ? '...' : failed ? '—' : formatCurrency(deals.reduce((sum, d) => sum + parseFloat(d.amount || '0'), 0), workspaceCurrency)}
          </div>
          <div className="text-xs text-muted-foreground mt-2">
            Total amount in stalled deals
          </div>
        </div>
      </div>

      <div className="flex items-center gap-4 bg-card border rounded-xl px-4 py-2">
        <Search className="w-4 h-4 text-muted-foreground" />
        <input 
          type="text"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="Filter by deal, contact or company..."
          className="flex-1 bg-transparent border-none outline-none text-sm py-2"
        />
        <Filter className="w-4 h-4 text-muted-foreground" />
      </div>

      {loading ? (
        <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
          <Loader2 className="w-8 h-8 animate-spin mb-4" />
          <p>Analyzing pipeline...</p>
        </div>
      ) : failed ? (
        // "Pipeline healthy" is the claim this page exists to make, so it is the one a
        // refused read may not borrow: the risk scan did not run, which is not the same
        // as the scan finding nothing at all (#2829).
        <InlineErrorState
          message={`Failed to check your pipeline for at-risk deals: ${reason}`}
          onRetry={refetch}
        />
      ) : filtered.length === 0 ? (
        <div className="p-20 text-center bg-card border border-dashed rounded-3xl">
          <div className="w-16 h-16 rounded-full bg-emerald-500/10 flex items-center justify-center mx-auto mb-4">
            <Zap className="w-8 h-8 text-emerald-500" />
          </div>
          {q ? (
            <>
              <h2 className="text-xl font-bold">No deals match “{q}”</h2>
              <p className="text-muted-foreground mt-2 max-w-sm mx-auto">
                That is the filter, not the pipeline — clear it to see every deal your rules flagged.
              </p>
              <button
                onClick={() => setQ('')}
                className="mt-4 px-3 py-1.5 rounded-lg border border-border text-sm font-medium hover:bg-muted transition-colors"
              >
                Clear filter
              </button>
            </>
          ) : (
            <>
              <h2 className="text-xl font-bold">Pipeline Healthy</h2>
              <p className="text-muted-foreground mt-2 max-w-sm mx-auto">
                No deals currently match your at-risk criteria. Great job keeping the momentum!
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="bg-card border rounded-2xl overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[640px]">
              <thead>
                <tr className="bg-muted/30 border-b">
                  <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Deal
                  </th>
                  <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Risk Factors
                  </th>
                  <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Stats
                  </th>
                  <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Value
                  </th>
                  <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-muted-foreground text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filtered.map((deal) => (
                  <tr key={deal.id} className="group hover:bg-muted/20 transition-colors">
                    <td className="px-6 py-4">
                      <div className="space-y-1">
                        <Link
                          href={`/tenant/deals/${deal.id}`}
                          className="font-bold text-primary hover:underline flex items-center gap-1.5"
                        >
                          {deal.title}
                          <ExternalLink className="w-3 h-3" />
                        </Link>
                        <div className="text-xs text-muted-foreground">
                          {deal.contactName} @ {deal.companyName || "Unknown"}
                        </div>
                        <div className="inline-flex px-2 py-0.5 rounded-md bg-muted text-[11px] font-bold uppercase tracking-wider border">
                          {deal.stageName}
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="space-y-2">
                        {deal.atRisk.reasons.map((reason, i) => (
                          <div
                            key={i}
                            className="flex items-start gap-2 text-xs text-destructive font-medium"
                          >
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            {reason}
                          </div>
                        ))}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-4">
                        <div className="text-center" title="Days since activity">
                          <div className="text-[11px] font-bold text-muted-foreground uppercase">
                            Idle
                          </div>
                          <div
                            className={cn(
                              "text-sm font-bold",
                              deal.atRisk.idleDays > 30
                                ? "text-destructive"
                                : "text-amber-600",
                            )}
                          >
                            {deal.atRisk.idleDays}d
                          </div>
                        </div>
                        <div className="text-center" title="Days in stage">
                          <div className="text-[11px] font-bold text-muted-foreground uppercase">
                            Stuck
                          </div>
                          <div className="text-sm font-bold">
                            {deal.atRisk.stageDays}d
                          </div>
                        </div>
                        <div className="text-center" title="AI Sentiment Score">
                          <div className="text-[11px] font-bold text-muted-foreground uppercase">
                            Mood
                          </div>
                          <div
                            className={cn(
                              "text-sm font-bold",
                              deal.atRisk.currentSentiment < 30
                                ? "text-destructive"
                                : "text-emerald-600",
                            )}
                          >
                            {deal.atRisk.currentSentiment}%
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="font-bold">{formatCurrency(deal.amount, workspaceCurrency)}</div>
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                        <Link
                          href={`/tenant/deals/${deal.id}`}
                          className="p-2 hover:bg-muted rounded-lg transition-colors text-muted-foreground hover:text-primary"
                          title="Open deal"
                          aria-label={`Open deal ${deal.title}`}
                        >
                          <ArrowUpRight className="w-4 h-4" />
                        </Link>
                        <button
                          onClick={() => { setNoteDeal(deal); setNoteText(''); }}
                          className="p-2 hover:bg-muted rounded-lg transition-colors text-muted-foreground hover:text-primary"
                          title="Quick Note"
                          aria-label={`Add a note to ${deal.title}`}
                        >
                          <MessageSquare className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Dialog open={!!noteDeal} onOpenChange={(open) => { if (!open && !noteSaving) setNoteDeal(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Quick note{noteDeal ? ` — ${noteDeal.title}` : ''}</DialogTitle>
          </DialogHeader>
          <textarea
            aria-label="Note"
            rows={4}
            className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
            placeholder="What should the team know about this deal?"
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
          />
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={noteSaving} onClick={() => setNoteDeal(null)}>Cancel</Button>
            <Button size="sm" disabled={noteSaving || !noteText.trim()} onClick={() => void saveNote()}>
              {noteSaving ? 'Saving…' : 'Add note'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
