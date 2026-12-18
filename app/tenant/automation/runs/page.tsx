/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * Run history for both automation engines (#4737).
 * Reads /api/tenant/automation/runs; nothing here writes.
 */
import { Fragment, useState } from 'react';
import Link from 'next/link';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import { formatDateTimeShort } from '@/lib/utils';
import { ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, Clock, History, XCircle } from 'lucide-react';
import { WorkflowRunDetail } from '@/components/tenant/automation/workflow-run-detail';
import type { RunEntry, RunsPage } from '@/lib/automation/runs';

type SourceFilter = 'all' | RunEntry['source'];

const FILTERS: { id: SourceFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'automation', label: 'Automations' },
  { id: 'workflow', label: 'Workflows' },
];

function statusStyle(status: string): string {
  if (status === 'success' || status === 'completed') return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300';
  if (status === 'failed' || status === 'error') return 'bg-red-100 text-red-700 dark:bg-red-950/30 dark:text-red-300';
  if (status === 'running') return 'bg-amber-100 text-amber-700 dark:bg-amber-950/30 dark:text-amber-300';
  return 'bg-muted text-muted-foreground';
}

function duration(run: RunEntry): string {
  if (!run.finishedAt) return run.status === 'running' ? 'running…' : '—';
  const ms = new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

export default function RunHistoryPage() {
  const [source, setSource] = useState<SourceFilter>('all');
  // #4737: one expanded workflow run at a time; its detail (per-action
  // outcomes, undo) loads from /api/tenant/workflows/executions/:id.
  const [expanded, setExpanded] = useState<string | null>(null);
  const { data, isLoading, error, refetch } = useApiQuery<RunsPage>(
    ['tenant', 'automation', 'runs'],
    '/api/tenant/automation/runs?limit=100',
  );

  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';
  const runs = (data?.data ?? []).filter((r) => source === 'all' || r.source === source);

  if (isLoading && !data) return <div className="p-6"><ListSkeleton /></div>;

  return (
    <div className="p-6 space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <Link href="/tenant/automation" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mb-1">
            <ArrowLeft className="w-3.5 h-3.5" /> Automation
          </Link>
          <h1 className="text-2xl font-bold flex items-center gap-2"><History className="w-6 h-6" /> Run History</h1>
          <p className="text-sm text-muted-foreground">Every automation and workflow run, newest first.</p>
        </div>
        <div className="flex gap-1 p-1 bg-muted rounded-xl">
          {FILTERS.map((f) => (
            <button key={f.id} onClick={() => setSource(f.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${source === f.id ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {stale && <InlineErrorState message={`Could not refresh, so the list below is the last read: ${reason}`} onRetry={refetch} />}

      {failed ? (
        <InlineErrorState message={`Failed to load run history: ${reason}`} onRetry={refetch} />
      ) : runs.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Clock className="w-12 h-12 mx-auto mb-4 opacity-40" />
          <p>No runs yet. They appear here as soon as an automation or workflow fires.</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/40">
              <tr>
                <th className="text-left px-3 py-2 font-semibold">Status</th>
                <th className="text-left px-3 py-2 font-semibold">Name</th>
                <th className="text-left px-3 py-2 font-semibold">Source</th>
                <th className="text-left px-3 py-2 font-semibold">Trigger</th>
                <th className="text-left px-3 py-2 font-semibold">Started</th>
                <th className="text-left px-3 py-2 font-semibold">Duration</th>
                <th className="text-left px-3 py-2 font-semibold">Error</th>
                <th className="text-left px-3 py-2 font-semibold">Details</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <Fragment key={`${run.source}-${run.id}`}>
                  <tr className="border-t border-border/60 hover:bg-muted/20 align-top">
                    <td className="px-3 py-2">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${statusStyle(run.status)}`}>
                        {(run.status === 'success' || run.status === 'completed')
                          ? <CheckCircle2 className="w-3 h-3" />
                          : (run.status === 'failed' || run.status === 'error') ? <XCircle className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                        {run.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-medium max-w-[220px] truncate">{run.name}</td>
                    <td className="px-3 py-2 text-muted-foreground capitalize">{run.source}</td>
                    <td className="px-3 py-2 text-muted-foreground">{run.trigger ?? '—'}</td>
                    <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{formatDateTimeShort(run.startedAt)}</td>
                    <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{duration(run)}</td>
                    <td className="px-3 py-2 text-red-600 dark:text-red-400 max-w-[280px] truncate" title={run.error ?? undefined}>{run.error ?? ''}</td>
                    <td className="px-3 py-2">
                      {run.source === 'workflow' ? (
                        <button
                          type="button"
                          aria-expanded={expanded === run.id}
                          onClick={() => setExpanded(expanded === run.id ? null : run.id)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                        >
                          {expanded === run.id ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          {expanded === run.id ? 'Hide' : 'View'}
                        </button>
                      ) : <span className="text-xs text-muted-foreground">—</span>}
                    </td>
                  </tr>
                  {expanded === run.id && run.source === 'workflow' && (
                    <tr className="border-t border-border/60">
                      <td colSpan={8}>
                        <WorkflowRunDetail executionId={run.id} onChanged={() => { void refetch(); }} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
