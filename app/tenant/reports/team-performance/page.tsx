/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import Link from 'next/link';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { ArrowLeft, RefreshCw, Users, User, Loader2, Download } from 'lucide-react';
import { formatCurrency, cn } from '@/lib/utils';
import { csvRow } from '@/lib/csv';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

interface Row {
  userId?: string | null;
  teamId?: string | null;
  name: string;
  total: number;
  converted: number;
  open: number;
  pipelineValue: string;
  conversionRate: number;
}

function toCsv(rows: Row[], label: string): string {
  const headers = [label, 'Total', 'Converted', 'Open', 'Conversion %', 'Pipeline value'];
  // #2340: names are user data — csvRow neutralises formula prefixes and
  // quotes every separator/line-break, which the old local escaper skipped.
  const lines = rows.map((r) => csvRow([r.name, r.total, r.converted, r.open, r.conversionRate, r.pipelineValue]));
  return [csvRow(headers), ...lines].join('\n');
}

function download(csv: string, filename: string) {
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function Table({ rows, label, icon }: { rows: Row[]; label: string; icon: React.ReactNode }) {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  const rate = (r: Row) =>
    cn(
      'font-medium',
      r.conversionRate >= 40 ? 'text-emerald-600 dark:text-emerald-400'
        : r.conversionRate >= 15 ? 'text-amber-600 dark:text-amber-400'
        : 'text-muted-foreground',
    );
  return (
    <div className="admin-card overflow-hidden">
      <div className="flex items-center justify-between p-4 border-b border-border">
        <h2 className="font-semibold flex items-center gap-2">{icon} {label}</h2>
        <button
          onClick={() => download(toCsv(rows, label), `${label.toLowerCase().replace(/\s+/g, '-')}.csv`)}
          className="text-sm inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border hover:bg-accent"
          disabled={rows.length === 0}
        >
          <Download className="w-3.5 h-3.5" /> CSV
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="p-6 text-sm text-muted-foreground">No leads yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground border-b border-border">
                <th className="px-4 py-2 font-medium">{label}</th>
                <th className="px-4 py-2 font-medium text-right">Total</th>
                <th className="px-4 py-2 font-medium text-right">Converted</th>
                <th className="px-4 py-2 font-medium text-right">Open</th>
                <th className="px-4 py-2 font-medium text-right">Conv. %</th>
                <th className="px-4 py-2 font-medium text-right">Pipeline</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={(r.userId ?? r.teamId ?? i).toString()} className="border-b border-border/50 last:border-0">
                  <td className="px-4 py-2.5">{r.name}</td>
                  <td className="px-4 py-2.5 text-right">{r.total}</td>
                  <td className="px-4 py-2.5 text-right">{r.converted}</td>
                  <td className="px-4 py-2.5 text-right">{r.open}</td>
                  <td className={cn('px-4 py-2.5 text-right', rate(r))}>{r.conversionRate}%</td>
                  <td className="px-4 py-2.5 text-right">{formatCurrency(Number(r.pipelineValue) || 0, workspaceCurrency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

interface TeamPerformanceResponse { data?: { byRep?: Row[]; byTeam?: Row[] } }

export default function TeamPerformancePage() {
  // #1328: TanStack Query — the Refresh button just calls refetch().
  //
  // #2829: one read feeds both tables, so a refusal printed "No leads yet." twice —
  // two independent-looking claims about a report that was never read, each with
  // its own disabled CSV button beside it. The `useEffect` toast was the only
  // mention of the failure, and it spoke for four seconds. One banner replaces
  // both, because one read is what failed.
  const { data, isLoading: loading, error, refetch } = useApiQuery<TeamPerformanceResponse>(
    ['tenant', 'reports', 'team-performance'],
    '/api/tenant/reports/team-performance',
  );
  const byRep: Row[] = data?.data?.byRep ?? [];
  const byTeam: Row[] = data?.data?.byTeam ?? [];
  const load = () => refetch();
  // #2872: one read feeds both tables, and the branch below keyed off `error` alone — so the
  // Refresh button, pressed while the last numbers were still on screen, swapped both tables for
  // an outage banner. Two different states: never read, or read and then refused.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <Link href="/tenant/reports" className="text-sm text-muted-foreground inline-flex items-center gap-1 hover:text-foreground">
            <ArrowLeft className="w-4 h-4" /> Reports
          </Link>
          <h1 className="text-xl font-bold tracking-tight mt-1">Team Performance</h1>
          <p className="text-sm text-muted-foreground">Lead volume, conversion and open pipeline by rep and by team.</p>
        </div>
        <button onClick={() => load()} className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-border text-sm hover:bg-accent">
          <RefreshCw className="w-4 h-4" /> Refresh
        </button>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh this report, so the tables below are the last read: ${reason}`}
          onRetry={refetch}
        />
      )}
      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading report…
        </div>
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load team performance: ${reason}`}
          onRetry={refetch}
        />
      ) : (
        <div className="space-y-6">
          <Table rows={byRep} label="Rep" icon={<User className="w-4 h-4" />} />
          <Table rows={byTeam} label="Team" icon={<Users className="w-4 h-4" />} />
        </div>
      )}
    </div>
  );
}
