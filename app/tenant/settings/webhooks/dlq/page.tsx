/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { AdminOnlyNotice } from '@/components/tenant/settings/admin-only-notice';
import { formatDateTimeShort } from '@/lib/utils';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { AlertTriangle, RotateCcw, Trash2, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';
import InlineErrorState from '@/components/shared/inline-error-state';

interface DLQEntry {
  id: string;
  jobType: string;
  jobId: string;
  queue: string;
  payload: Record<string, unknown>;
  errorMessage: string;
  attempts: number;
  maxAttempts: number;
  status: string;
  createdAt: string;
}

import { postDlqAction } from '@/lib/api/dlq-client';
import { useSettingsIdentity } from '@/components/tenant/settings/settings-identity';

const limit = 20;

export default function WebhookDLQPage() {
  // #5021: retry/purge answer 403 unless the caller is an admin; hide them, don't 403 after the click. The reads are admin-only too (finder4 #7).
  const { isAdmin, ready: identityReady } = useSettingsIdentity();
  const canManage = !identityReady || isAdmin;
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);

  // #1328: DLQ list via TanStack Query (was raw fetch + useEffect). page is part
  // of the key so paging refetches and caches per page.
  const { data, isLoading: loading, error: dlqError, refetch } = useApiQuery<{ data?: DLQEntry[]; total?: number }>(
    ['tenant', 'webhooks', 'dlq', { page }],
    `/api/tenant/webhooks/dlq?${new URLSearchParams({ page: String(page), limit: String(limit) })}`,
    { enabled: canManage },
  );
  const entries: DLQEntry[] = data?.data ?? [];
  const total = data?.total ?? 0;
  // #2872: the list survived a failed refresh by accident — the banner only ever
  // rendered inside `entries.length === 0` — so the rows stayed up with nothing on
  // screen saying they had stopped updating. Retry an entry, the refetch behind
  // `reload()` fails, and the row sits there looking untouched: the operator cannot
  // tell a refused refresh from a retry that did nothing, so they press it again.
  const failed = Boolean(dlqError) && !data;
  const stale = Boolean(dlqError) && Boolean(data);
  const reason = dlqError?.message || 'no response from the server';

  const reload = () => queryClient.invalidateQueries({ queryKey: ['tenant', 'webhooks', 'dlq'] });

  const totalPages = Math.max(1, Math.ceil(total / limit));

  const retryMutation = useMutation({
    mutationFn: (id: string) =>
      postDlqAction<{ succeeded?: number; failed?: number }>({ action: 'retry', ids: [id] }),
    onSuccess: (d) => {
      if ((d.succeeded ?? 0) > 0) { toast.success('Retried successfully'); reload(); }
      else toast.error((d.failed ?? 0) > 0 ? 'Retry failed' : 'No entry found');
    },
    onError: (e) => toast.error(`Retry failed: ${e.message}`),
  });
  // Track which specific row is retrying so only that button shows a spinner.
  const retrying = retryMutation.isPending && retryMutation.variables
    ? new Set([retryMutation.variables])
    : new Set<string>();
  const retryEntry = (id: string) => retryMutation.mutate(id);

  const retryAllMutation = useMutation({
    mutationFn: () =>
      postDlqAction<{ succeeded?: number; failed?: number }>({ action: 'retry_all' }),
    onSuccess: (d) => { toast.success(`Retried ${d.succeeded ?? 0} entries, ${d.failed ?? 0} failed`); reload(); },
    onError: (e) => toast.error(`Retry all failed: ${e.message}`),
  });
  const purging = retryAllMutation.isPending;
  const retryAll = () => retryAllMutation.mutate();

  const purgeMutation = useMutation({
    mutationFn: (id: string) =>
      postDlqAction<{ purged?: number }>({ action: 'purge', ids: [id] }),
    onSuccess: (d) => { if ((d.purged ?? 0) > 0) { toast.success('Purged'); reload(); } },
    onError: (e) => toast.error(`Purge failed: ${e.message}`),
  });

  const purgeEntry = async (id: string) => {
    await confirmThen('Permanently delete this DLQ entry?', async () => {
      purgeMutation.mutate(id);
    });
  };

  // finder4 #7: the reads are admin-only too; say so instead of showing a 403.
  if (identityReady && !isAdmin) return <AdminOnlyNotice what="failed webhook deliveries" />;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Dead Letter Queue</h1>
          <p className="text-sm text-muted-foreground">Failed webhook deliveries that exceeded retry limits</p>
        </div>
        {canManage && entries.length > 0 && (
          <button
            onClick={retryAll}
            disabled={purging}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50"
          >
            {purging ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
            Retry All Pending
          </button>
        )}
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh the dead letter queue, so the entries below are the last read — a retry you just ran may already have taken: ${reason}`}
          onRetry={() => void refetch()}
        />
      )}
      {loading ? (
        <div className="space-y-3">
          {[...Array(5)].map((_, i) => <div key={i} className="h-20 bg-muted rounded-2xl animate-pulse" />)}
        </div>
      ) : failed ? (
        // #2829: "No dead letter entries" is the all-clear the DLQ exists to
        // withhold — a failed read prints it over a real backlog.
        <InlineErrorState
          message={`Could not load the dead letter queue — this is a failed request, not an empty queue. (${reason})`}
          onRetry={() => void refetch()}
        />
      ) : entries.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <AlertTriangle className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No dead letter entries</p>
          <p className="text-sm text-muted-foreground mt-1">Failed webhooks that exceed retry limits will appear here</p>
        </div>
      ) : (
        <div className="space-y-3">
          {entries.map(entry => (
            <div key={entry.id} className="rounded-2xl border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-semibold">{entry.jobType}</span>
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400">
                      {entry.status}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {entry.attempts}/{entry.maxAttempts} attempts
                    </span>
                  </div>
                  <p className="text-xs font-mono text-red-500 mb-2">{entry.errorMessage}</p>
                  {entry.payload && (
                    <pre className="text-[11px] font-mono bg-muted rounded-lg p-2 overflow-x-auto text-muted-foreground max-h-24 overflow-y-auto">
                      {JSON.stringify(entry.payload, null, 2)}
                    </pre>
                  )}
                  <p className="text-xs text-muted-foreground mt-2">
                    Created: {formatDateTimeShort(entry.createdAt)}
                  </p>
                </div>
                {canManage && <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => retryEntry(entry.id)}
                    disabled={retrying.has(entry.id)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-accent hover:border-violet-300 disabled:opacity-50"
                  >
                    {retrying.has(entry.id) ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                    Retry
                  </button>
                  <button
                    onClick={() => purgeEntry(entry.id)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-red-50 hover:border-red-300 hover:text-red-600"
                  >
                    <Trash2 className="w-3 h-3" />
                    Purge
                  </button>
                </div>}
              </div>
            </div>
          ))}
        </div>
      )}

      {total > limit && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            Page {page} of {totalPages} ({total} total)
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border text-sm hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-4 h-4" />Prev
            </button>
            <button
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border text-sm hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Next<ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
