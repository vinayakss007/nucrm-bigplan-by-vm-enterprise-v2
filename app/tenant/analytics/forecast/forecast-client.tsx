/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useMemo, type ComponentProps } from 'react';
import useSWR from 'swr';
import { TrendingUp, DollarSign, BarChart3, Target } from 'lucide-react';
import { cn, formatCurrency } from '@/lib/utils';
import InlineErrorState from '@/components/shared/inline-error-state';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from '@/components/charts/lazy-recharts';
// Derive the Tooltip `formatter` type from the installed recharts Tooltip so it
// matches the resolved version (recharts' type aliases aren't reliably exported
// from root); coerce in-body to preserve exact output.
type TooltipFormatter = NonNullable<ComponentProps<typeof Tooltip>['formatter']>;
import { getStageProbability, calculateWeightedValue } from '@/lib/forecast';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

interface Deal {
  id: string;
  title: string;
  amount: string | number | null;
  close_date?: string;
  closeDate?: string;
  stage_name?: string;
  stageName?: string;
  stage?: string;
}

interface MonthlyForecast {
  month: string;
  total: number;
  weighted: number;
  count: number;
}

export default function ForecastPage() {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  const { data: dealsRes, error: dealsErr, mutate } = useSWR('/api/tenant/deals?limit=500');
  const deals = useMemo(() => (dealsRes?.data ?? []) as Deal[], [dealsRes?.data]);
  const loading = !dealsRes && !dealsErr;
  // #2849: `?? []` makes a refused read indistinguishable from a workspace with
  // no open deals, and this page's four cards are computed from it — an unread
  // forecast printed ₹0 / 0 / "No deals found". `dealsErr` was bound and used
  // only to end the spinner. SWR's error is an Error OBJECT, so derive a string
  // (the crash `leaderboards-client.tsx:54-56` records).
  const dealsUnread = dealsErr
    ? (dealsErr instanceof Error ? dealsErr.message : String(dealsErr))
    : null;

  const next6Months = useMemo(() => {
    const now = new Date();
    const months: string[] = [];
    for (let i = 0; i < 6; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    return months;
  }, []);

  const monthlyData = useMemo((): MonthlyForecast[] =>
    next6Months.map(ym => {
      const matching = deals.filter(d => {
        const cd = d.close_date || d.closeDate;
        if (!cd) return false;
        return cd.slice(0, 7) === ym;
      });
      const total = matching.reduce((s, d) => s + parseFloat(String(d.amount || 0)), 0);
      const weighted = matching.reduce((s, d) => {
        const amt = parseFloat(String(d.amount || 0));
        const stage = d.stage_name || d.stageName || d.stage || '';
        return s + calculateWeightedValue(amt, stage);
      }, 0);
      return { month: ym, total, weighted, count: matching.length };
    }),
    [deals, next6Months],
  );

  const totalPipeline = useMemo(() => deals.reduce((s, d) => s + parseFloat(String(d.amount || 0)), 0), [deals]);
  const weightedForecast = useMemo(() =>
    deals.reduce((s, d) => {
      const stage = d.stage_name || d.stageName || d.stage || '';
      return s + calculateWeightedValue(parseFloat(String(d.amount || 0)), stage);
    }, 0),
    [deals],
  );
  const dealCount = deals.length;
  const avgDealSize = useMemo(() => (dealCount > 0 ? totalPipeline / dealCount : 0), [totalPipeline, dealCount]);

  const topDeals = useMemo(() =>
    [...deals]
      .map(d => ({
        ...d,
        weightedValue: calculateWeightedValue(parseFloat(String(d.amount || 0)), d.stage_name || d.stageName || d.stage || ''),
        probability: getStageProbability(d.stage_name || d.stageName || d.stage || ''),
      }))
      .sort((a, b) => b.weightedValue - a.weightedValue)
      .slice(0, 10),
    [deals],
  );

  const chartData = useMemo(() =>
    monthlyData.map(d => ({
      name: new Date(d.month + '-01').toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
      pipeline: Math.round(d.total),
      weighted: Math.round(d.weighted),
    })),
    [monthlyData],
  );

  // #2872: the early return below keyed off the flag alone, but SWR keeps `data` when a
  // revalidation of a read that already succeeded fails — and this is a page operators sit on, so
  // the focus revalidation fires constantly. A hiccup while tabbing back replaced a forecast that
  // was on screen, with its four cards and two charts, with an outage page. `failed` is the deal
  // list that never answered; `stale` is the last read, and stays.
  const failed = Boolean(dealsErr) && !dealsRes;
  const stale = Boolean(dealsErr) && Boolean(dealsRes);

  if (failed) {
    return (
      <div className="space-y-5">
        <InlineErrorState
          message={`The deal list behind this forecast did not load (${dealsUnread}). Total pipeline, weighted forecast, deal count and average size all come from that read, so none of them is known.`}
          onRetry={() => void mutate()}
        />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-5 animate-pulse">
        <div className="h-6 w-48 bg-muted rounded" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="admin-card p-4 rounded-xl"><div className="h-4 w-20 bg-muted rounded mb-2" /><div className="h-7 w-28 bg-muted rounded" /></div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 animate-fade-in">
      <div>
        <h1 className="text-lg font-bold flex items-center gap-2"><TrendingUp className="w-5 h-5" />Revenue Forecast</h1>
        <p className="text-sm text-muted-foreground">Weighted pipeline projections based on deal stages</p>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the projection below is the last read (${dealsUnread}). Total pipeline, weighted forecast, deal count and average size are what this page had before the refresh failed.`}
          onRetry={() => void mutate()}
        />
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: 'Total Pipeline', value: formatCurrency(totalPipeline, workspaceCurrency), icon: DollarSign, color: 'text-violet-600', bg: 'bg-violet-50 dark:bg-violet-950/20' },
          { label: 'Weighted Forecast', value: formatCurrency(weightedForecast, workspaceCurrency), icon: Target, color: 'text-emerald-600', bg: 'bg-emerald-50 dark:bg-emerald-950/20' },
          { label: 'Deal Count', value: String(dealCount), icon: BarChart3, color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-950/20' },
          { label: 'Avg Deal Size', value: formatCurrency(avgDealSize, workspaceCurrency), icon: TrendingUp, color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-950/20' },
        ].map(s => (
          <div key={s.label} className="admin-card p-4 rounded-xl border border-border">
            <div className="flex items-center gap-2 mb-1">
              <div className={cn('w-7 h-7 rounded-lg flex items-center justify-center', s.bg)}>
                <s.icon className={cn('w-3.5 h-3.5', s.color)} />
              </div>
              <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">{s.label}</span>
            </div>
            <p className="text-lg font-bold">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Chart */}
      <div className="admin-card p-6 rounded-xl border border-border">
        <h2 className="font-semibold text-sm mb-4">Monthly Projections (Next 6 Months)</h2>
        {chartData.some(d => d.pipeline > 0 || d.weighted > 0) ? (
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="name" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} tickFormatter={(v: number) => `${formatCurrency(Math.round(v / 1000), workspaceCurrency)}k`} />
              <Tooltip formatter={((val) => formatCurrency(Number(val ?? 0), workspaceCurrency)) as TooltipFormatter} />
              <Bar dataKey="pipeline" fill="#8b5cf6" name="Pipeline" radius={[4, 4, 0, 0]} opacity={0.3} />
              <Bar dataKey="weighted" fill="#8b5cf6" name="Weighted" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex items-center justify-center h-[200px] text-muted-foreground text-sm">
            No deals with close dates in the next 6 months
          </div>
        )}
      </div>

      {/* Top deals table */}
      <div className="admin-card rounded-xl border border-border overflow-hidden">
        <div className="px-4 py-3 border-b border-border">
          <h2 className="font-semibold text-sm">Top 10 Deals by Weighted Value</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="border-b border-border bg-muted/30">
                <th className="px-4 py-2.5 text-left text-xs font-semibold text-muted-foreground">
                  Deal
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold text-muted-foreground">
                  Stage
                </th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold text-muted-foreground">
                  Amount
                </th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold text-muted-foreground">
                  Probability
                </th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold text-muted-foreground">
                  Weighted
                </th>
              </tr>
            </thead>
            <tbody>
              {topDeals.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-8 text-center text-muted-foreground"
                  >
                    No deals found
                  </td>
                </tr>
              ) : (
                topDeals.map((d) => (
                  <tr
                    key={d.id}
                    className="border-b border-border hover:bg-accent/30 transition-colors"
                  >
                    <td className="px-4 py-2.5 font-medium">{d.title}</td>
                    <td className="px-4 py-2.5 text-muted-foreground capitalize">
                      {(
                        d.stage_name ||
                        d.stageName ||
                        d.stage ||
                        "Unknown stage"
                      ).replace(/_/g, " ")}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {formatCurrency(parseFloat(String(d.amount || 0)), workspaceCurrency)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {Math.round(d.probability * 100)}%
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold text-violet-600">
                      {formatCurrency(d.weightedValue, workspaceCurrency)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
