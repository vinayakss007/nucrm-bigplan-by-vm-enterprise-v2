/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect } from 'react';
import { AdminOnlyNotice } from '@/components/tenant/settings/admin-only-notice';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Webhook, ChevronLeft, ChevronRight, AlertCircle, CheckCircle2, Clock, Loader2, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import { cn, formatDateTimeShort } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { useSettingsIdentity } from '@/components/tenant/settings/settings-identity';

interface WebhookLog {
  id: string;
  url: string;
  status: string;
  attempt: number;
  responseStatus: number | null;
  deliveredAt: string | null;
  createdAt: string;
  errorMessage: string | null;
  eventType: string;
}

const STATUS_FILTERS = ['all', 'pending', 'delivered', 'failed'] as const;

function getStatusConfig(status: string) {
  switch (status) {
    case 'delivered':
      return { icon: CheckCircle2, color: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400' };
    case 'failed':
      return { icon: AlertCircle, color: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400' };
    default:
      return { icon: Clock, color: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-950/40 dark:text-yellow-400' };
  }
}

const limit = 20;

export default function WebhookLogsPage() {
  // #5021: retry/purge answer 403 unless the caller is an admin; hide them, don't 403 after the click. The reads are admin-only too (finder4 #7).
  const { isAdmin, ready: identityReady } = useSettingsIdentity();
  const canManage = !identityReady || isAdmin;
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [eventFilter, setEventFilter] = useState<string>('');
  // Remembers event types seen across pages so the dropdown doesn't lose
  // options when a filtered page returns a narrower set.
  const [eventTypes, setEventTypes] = useState<string[]>([]);

  // #1328: logs via TanStack Query (was raw fetch + useEffect). page/status/
  // event are part of the key so each view refetches and caches independently.
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (statusFilter !== 'all') params.set('status', statusFilter);
  if (eventFilter) params.set('event', eventFilter);
  const { data, isLoading: loading, error: logsError, refetch: refetchLogs } = useApiQuery<{ data?: WebhookLog[]; total?: number }>(
    ['tenant', 'webhooks', 'logs', { page, statusFilter, eventFilter }],
    `/api/tenant/webhooks/logs?${params}`,
    { enabled: canManage },
  );
  const logs: WebhookLog[] = data?.data ?? [];
  const total = data?.total ?? 0;
  // #2872: the branch below keyed on `logsError` alone, and a delivered retry
  // invalidates this key (its `onSuccess`), so the state right after a successful
  // retry was the table of deliveries replaced by an outage banner — including the
  // row the operator just fixed. A page whose whole job is showing failed deliveries
  // goes blank on the delivery it is supposed to prove.
  const failed = Boolean(logsError) && !data;
  const stale = Boolean(logsError) && Boolean(data);
  const reason = logsError?.message || 'no response from the server';

  // #2391: the retry endpoint had never been reachable — it queried columns that
  // do not exist — and nothing in the product called it. The failed rows are
  // already listed here, so the action belongs next to them.
  const queryClient = useQueryClient();
  const retry = useMutation({
    mutationFn: async (id: string) => {
      // #3408: canonical client throws on a refused retry with the server's message.
      return fetchJsonOrThrow<{ data?: { status?: string } }>('/api/tenant/webhooks/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delivery_id: id }),
      });
    },
    onSuccess: (d) => {
      toast.success(d.data?.status === 'delivered' ? 'Delivered' : `Retry ${d.data?.status ?? 'failed'}`);
      void queryClient.invalidateQueries({ queryKey: ['tenant', 'webhooks', 'logs'] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Retry failed'),
  });

  // Preserve the original behavior: accumulate discovered event types for the
  // filter dropdown as pages load.
  useEffect(() => {
    const events = [...new Set((data?.data ?? []).map((l) => l.eventType).filter(Boolean))] as string[];
    if (events.length) setEventTypes((prev) => [...new Set([...prev, ...events])]);
  }, [data]);

  const totalPages = Math.max(1, Math.ceil(total / limit));

  const truncateUrl = (url: string, max = 40) => {
    return url.length > max ? url.slice(0, max) + '...' : url;
  };

  // finder4 #7: the reads are admin-only too; say so instead of showing a 403.
  if (identityReady && !isAdmin) return <AdminOnlyNotice what="webhook delivery logs" />;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Webhook Delivery Logs</h1>
          <p className="text-sm text-muted-foreground">View delivery history and troubleshoot webhook failures</p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">Status:</span>
          {STATUS_FILTERS.map(f => (
            <button
              key={f}
              onClick={() => { setStatusFilter(f); setPage(1); }}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors capitalize',
                statusFilter === f
                  ? 'bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-400'
                  : 'bg-muted text-muted-foreground hover:bg-accent'
              )}
            >
              {f}
            </button>
          ))}
        </div>
        {eventTypes.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Event:</span>
            <select
              value={eventFilter}
              onChange={e => { setEventFilter(e.target.value); setPage(1); }}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-muted text-muted-foreground hover:bg-accent border-0 focus:ring-2 focus:ring-violet-500"
            >
              <option value="">All events</option>
              {eventTypes.map(ev => (
                <option key={ev} value={ev}>{ev}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh the delivery logs, so the rows below are the last read: ${reason}`}
          onRetry={refetchLogs}
        />
      )}
      {loading ? (
        <div className="admin-card p-5 space-y-4">
          {[...Array(5)].map((_, i) => <div key={i} className="h-12 bg-muted rounded-xl animate-pulse" />)}
        </div>
      ) : failed ? (
        <InlineErrorState message={`Failed to load the delivery logs: ${reason}`} onRetry={refetchLogs} />
      ) : logs.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <Webhook className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No delivery logs</p>
          <p className="text-sm text-muted-foreground mt-1">Webhook delivery attempts will appear here</p>
        </div>
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="px-4 py-3 font-medium text-muted-foreground">
                    Event Type
                  </th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">URL</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Status</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">
                    Attempts
                  </th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">
                    HTTP Code
                  </th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">Error</th>
                  <th className="px-4 py-3 font-medium text-muted-foreground">
                    Timestamp
                  </th>
                  <th className="px-4 py-3 font-medium text-muted-foreground text-right">
                    Retry
                  </th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => {
                  const sc = getStatusConfig(log.status);
                  const StatusIcon = sc.icon;
                  return (
                    <tr
                      key={log.id}
                      className="border-b border-border last:border-0 hover:bg-accent/50"
                    >
                      <td className="px-4 py-3">
                        <span className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded">
                          {log.eventType}
                        </span>
                      </td>
                      <td
                        className="px-4 py-3 text-muted-foreground text-xs font-mono"
                        title={log.url}
                      >
                        {truncateUrl(log.url)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full",
                            sc.color,
                          )}
                        >
                          <StatusIcon className="w-3 h-3" />
                          {log.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground text-center">
                        {log.attempt}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {log.responseStatus ?? "-"}
                      </td>
                      <td
                        className="px-4 py-3 text-xs text-red-500 max-w-[200px] truncate"
                        title={log.errorMessage || ""}
                      >
                        {log.errorMessage || "-"}
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                        {formatDateTimeShort(log.deliveredAt || log.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canManage && (log.status === "failed" || log.status === "dead_letter") && (
                          <button
                            onClick={() => retry.mutate(log.id)}
                            disabled={retry.isPending}
                            title="Send this delivery again"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border text-xs font-medium hover:bg-accent disabled:opacity-50"
                          >
                            {retry.isPending && retry.variables === log.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RotateCcw className="w-3 h-3" />
                            )}
                            Retry
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Pagination */}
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
