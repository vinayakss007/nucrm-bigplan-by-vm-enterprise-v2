/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { 
  AlertTriangle, Clock, RefreshCw, Loader2, 
  CheckCircle, XCircle
} from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import toast from 'react-hot-toast';

interface DunningAttempt {
  id: string;
  subscriptionId: string;
  attemptNumber: number;
  status: string;
  scheduledAt: string;
  executedAt: string | null;
  paymentAmount: number | null;
  errorMessage: string | null;
  retryCount: number;
  tenant?: {
    name: string;
    id: string;
  };
}

export default function DunningDashboard() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<'all' | 'pending' | 'succeeded' | 'failed'>('all');

  // #1328: TanStack Query replaces fetch + useEffect + useState.
  const queryKey = ['superadmin', 'billing', 'dunning'] as const;
  // #2829: a dunning dashboard is a money panel. `attempts = data?.data ?? []` made
  // a refused read answer "0 pending retries, ₹0 total, no attempts found" — the
  // all-clear on exactly the payments nobody has chased up yet. The `useEffect`
  // toast spoke for four seconds and left that behind; the banner is the permanent
  // answer, and each card refuses to state a number for a read that never happened.
  const { data, isLoading, error, refetch } = useApiQuery<{ data?: DunningAttempt[] }>(queryKey, '/api/superadmin/billing/dunning');
  const attempts: DunningAttempt[] = data?.data ?? [];
  const loading = isLoading;
  // #2872: the four cards and the table body keyed off `error` alone, and TanStack
  // Query keeps `data` when a revalidation of a read that already succeeded fails —
  // which `retryMutation`'s `invalidateQueries` fires after every retry. A retried
  // payment whose reload was refused therefore emptied a money panel that still had
  // every attempt in the cache and read "— / — / — / —" over it.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const retryMutation = useMutation({
    mutationFn: async (subscriptionId: string) => {
      // #3408: canonical client throws on a refused retry with the server's message.
      const d = await fetchJsonOrThrow<{ data: { message: string } }>('/api/tenant/billing/dunning/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscriptionId }),
      });
      return d.data.message;
    },
    onSuccess: (message) => { toast.success(message); queryClient.invalidateQueries({ queryKey }); },
    onError: (e: Error) => toast.error(e.message || 'An error occurred'),
  });
  const retrying = retryMutation.isPending ? (retryMutation.variables ?? null) : null;
  const handleRetry = (subscriptionId: string) => retryMutation.mutate(subscriptionId);

  // The retry endpoint acts on the caller's own workspace, so a row from
  // another tenant can only be retried from that tenant's session. Hide the
  // button rather than offer an action that always answers 403.
  const { data: meData } = useApiQuery<{ data?: { ownTenantId?: string | null; currentTenantId?: string | null } }>(
    ['superadmin', 'me'],
    '/api/superadmin/me',
  );
  const myTenantId = meData?.data?.currentTenantId ?? meData?.data?.ownTenantId ?? null;

  const filteredAttempts = attempts.filter(a => {
    if (filter === 'all') return true;
    return a.status === filter;
  });

  const statusColors = {
    pending: 'bg-amber-100 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400',
    succeeded: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400',
    // Legacy rows written before the vocabulary was aligned.
    completed: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400',
    failed: 'bg-red-100 text-red-600 dark:bg-red-900/20 dark:text-red-400',
    cancelled: 'bg-gray-100 text-gray-600 dark:bg-gray-900/20 dark:text-gray-400',
  };

  if (loading) {
    return (
      <div className="animate-pulse space-y-4">
        <div className="h-8 w-40 bg-muted rounded"/>
        <div className="admin-card h-48"/>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold">Dunning Dashboard</h1>
          <p className="text-sm text-muted-foreground">Manage failed payments and retries</p>
        </div>
        <button
          onClick={() => refetch()}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border hover:bg-accent text-xs font-medium transition-colors"
        >
          <RefreshCw className="w-3 h-3" />
          Refresh
        </button>
      </div>

      {/* Summary Cards */}
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the attempts below are the last read: ${reason}. A retry the server has since finished may still be shown as pending.`}
          onRetry={refetch}
        />
      )}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="admin-card p-4">
          <div className="flex items-center gap-2 mb-2">
            <AlertTriangle className="w-4 h-4 text-amber-500" />
            <span className="text-xs font-medium text-muted-foreground">Pending Retries</span>
          </div>
          <p className="text-2xl font-bold">
            {failed ? '—' : attempts.filter(a => a.status === 'pending').length}
          </p>
        </div>
        <div className="admin-card p-4">
          <div className="flex items-center gap-2 mb-2">
            <CheckCircle className="w-4 h-4 text-emerald-500" />
            <span className="text-xs font-medium text-muted-foreground">Completed</span>
          </div>
          <p className="text-2xl font-bold">
            {failed ? '—' : attempts.filter(a => a.status === 'succeeded').length}
          </p>
        </div>
        <div className="admin-card p-4">
          <div className="flex items-center gap-2 mb-2">
            <XCircle className="w-4 h-4 text-red-500" />
            <span className="text-xs font-medium text-muted-foreground">Failed</span>
          </div>
          <p className="text-2xl font-bold">
            {failed ? '—' : attempts.filter(a => a.status === 'failed').length}
          </p>
        </div>
        <div className="admin-card p-4">
          <div className="flex items-center gap-2 mb-2">
            <Clock className="w-4 h-4 text-blue-500" />
            <span className="text-xs font-medium text-muted-foreground">Total Amount</span>
          </div>
          <p className="text-2xl font-bold">
            {failed ? '—' : formatCurrency(attempts.reduce((sum, a) => sum + Number(a.paymentAmount || 0), 0))}
          </p>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex gap-2">
        {(['all', 'pending', 'succeeded', 'failed'] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={cn(
              'px-3 py-1.5 rounded-xl text-xs font-medium transition-colors',
              filter === f 
                ? 'bg-violet-600 text-white' 
                : 'bg-muted hover:bg-muted/80 text-foreground'
            )}
          >
            {f === 'succeeded' ? 'Completed' : f.charAt(0).toUpperCase() + f.slice(1)}
          </button>
        ))}
      </div>

      {/* Attempts Table */}
      <div className="admin-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="border-b border-border bg-muted/50">
                <th className="text-left p-4 font-medium text-muted-foreground">Tenant</th>
                <th className="text-left p-4 font-medium text-muted-foreground">Attempt</th>
                <th className="text-left p-4 font-medium text-muted-foreground">Status</th>
                <th className="text-left p-4 font-medium text-muted-foreground">Amount</th>
                <th className="text-left p-4 font-medium text-muted-foreground">Scheduled</th>
                <th className="text-left p-4 font-medium text-muted-foreground">Executed</th>
                <th className="text-left p-4 font-medium text-muted-foreground">Error</th>
                <th className="text-right p-4 font-medium text-muted-foreground">Actions</th>
              </tr>
            </thead>
            <tbody>
              {failed ? (
                <tr>
                  <td colSpan={8} className="p-4">
                    <InlineErrorState
                      message={`Failed to load dunning attempts: ${reason}`}
                      onRetry={refetch}
                    />
                  </td>
                </tr>
              ) : filteredAttempts.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-6 sm:p-8 text-center text-muted-foreground">
                    No dunning attempts found
                  </td>
                </tr>
              ) : (
                filteredAttempts.map((attempt) => (
                  <tr key={attempt.id} className="border-b border-border hover:bg-muted/30">
                    <td className="p-4">
                      <div>
                        <p className="font-medium">{attempt.tenant?.name || 'Unknown'}</p>
                        <p className="text-xs text-muted-foreground">{attempt.subscriptionId}</p>
                      </div>
                    </td>
                    <td className="p-4">
                      <span className="font-mono text-xs">#{attempt.attemptNumber}</span>
                    </td>
                    <td className="p-4">
                      <span className={cn(
                        'px-2 py-1 rounded-full text-xs font-semibold capitalize',
                        statusColors[attempt.status as keyof typeof statusColors] || statusColors.pending
                      )}>
                        {attempt.status}
                      </span>
                    </td>
                    <td className="p-4">
                      {attempt.paymentAmount ? formatCurrency(attempt.paymentAmount) : '-'}
                    </td>
                    <td className="p-4">
                      <div className="flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                        <span className="text-xs">
                          {new Date(attempt.scheduledAt).toLocaleDateString()}
                        </span>
                      </div>
                    </td>
                    <td className="p-4">
                      {attempt.executedAt 
                        ? new Date(attempt.executedAt).toLocaleDateString()
                        : '-'
                      }
                    </td>
                    <td className="p-4">
                      {attempt.errorMessage 
                        ? <span className="text-xs text-red-500 truncate max-w-[200px] block">{attempt.errorMessage}</span>
                        : '-'
                      }
                    </td>
                    <td className="p-4 text-right">
                      {attempt.status === 'pending' && (!myTenantId || attempt.tenant?.id === myTenantId) && (
                        <button
                          onClick={() => handleRetry(attempt.subscriptionId)}
                          disabled={retrying === attempt.subscriptionId}
                          className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium transition-colors disabled:opacity-50 ml-auto"
                        >
                          {retrying === attempt.subscriptionId ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3 h-3" />
                          )}
                          Retry
                        </button>
                      )}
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
