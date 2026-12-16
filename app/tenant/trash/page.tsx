/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Trash2, RotateCcw, AlertTriangle, X, Clock, Check } from 'lucide-react';
import { cn, formatRelativeTime } from '@/lib/utils';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { BulkActionBar } from '@/components/ui/bulk-action-bar';
import toast from 'react-hot-toast';
import InlineErrorState from '@/components/shared/inline-error-state';

const TYPE_CONFIG: Record<string, { label: string; color: string }> = {
  contact: { label: 'Contact',  color: 'text-violet-600 bg-violet-100 dark:bg-violet-900/20 dark:text-violet-400' },
  deal:    { label: 'Deal',     color: 'text-blue-600 bg-blue-100 dark:bg-blue-900/20 dark:text-blue-400' },
  task:    { label: 'Task',     color: 'text-amber-600 bg-amber-100 dark:bg-amber-900/20 dark:text-amber-400' },
  company: { label: 'Company',  color: 'text-emerald-600 bg-emerald-100 dark:bg-emerald-900/20 dark:text-emerald-400' },
};

interface TrashItem {
  id: string;
  name: string;
  resource_type: string;
  email?: string;
  extra?: string;
  deleted_at: string;
  days_remaining: number;
}

/** One row of the bulk PATCH response (#465). */
interface BulkRestoreResult {
  index: number;
  id: string;
  resource_type: string;
  status: 'restored' | 'denied' | 'not-found' | 'failed';
  error?: string;
}

/** Items per PATCH; the server caps one request at 500. */
const BULK_RESTORE_CHUNK = 100;

const selectionKey = (item: Pick<TrashItem, 'id' | 'resource_type'>) => `${item.resource_type}:${item.id}`;

export default function TrashPage() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // #1328: trash items via TanStack Query (was raw fetch + useEffect). filter is
  // part of the key so switching tabs refetches and caches per view.
  const { data, isLoading: loading, error: trashError, refetch } = useApiQuery<{ data?: TrashItem[] }>(
    ['tenant', 'trash', { filter }],
    '/api/tenant/trash' + (filter !== 'all' ? `?type=${filter}` : ''),
  );
  const items: TrashItem[] = data?.data ?? [];
  // #2872: restore and permanent delete both call `load()`, which invalidates the
  // `['tenant','trash']` prefix — the very view the operator is looking at, plus every
  // other type tab. TanStack Query hands the page back the `data` it already had when
  // that refresh is refused, and the branch below keyed off `trashError && !items.length`:
  // a bin the last read said was empty got the outage card ("this is a failed request,
  // not an empty one") when it was in fact an answered bin whose *refresh* failed, and a
  // bin that still had rows on screen got no mention that the restore just now clicked
  // might not be reflected. The tabs count `items` too, so a read that never answered
  // printed `All (0)` and four per-type zeros above nothing — the same false all-clear
  // #2829 removed from the sentence, left standing in the tallies.
  const failed = Boolean(trashError) && !data;
  const stale = Boolean(trashError) && Boolean(data);
  const reason = trashError?.message || 'no response from the server';
  const load = () => queryClient.invalidateQueries({ queryKey: ['tenant', 'trash'] });

  const restoreMutation = useMutation({
    mutationFn: async (item: TrashItem) => {
      await fetchJsonOrThrow('/api/tenant/trash', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, resource_type: item.resource_type }),
      });
      return item;
    },
    onSuccess: (item) => { toast.success(`${item.name} restored`); load(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const restoring = restoreMutation.isPending ? (restoreMutation.variables?.id ?? null) : null;
  const restore = async (item: TrashItem) => {
    await confirmThen(`Restore "${item.name}"?`, async () => { restoreMutation.mutate(item); });
  };

  const deleteMutation = useMutation({
    mutationFn: async (item: TrashItem) => {
      await fetchJsonOrThrow('/api/tenant/trash', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, resource_type: item.resource_type }),
      });
    },
    onSuccess: () => { toast.success('Permanently deleted'); load(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const deleting = deleteMutation.isPending ? (deleteMutation.variables?.id ?? null) : null;
  const permanentDelete = async (item: TrashItem) => {
    await confirmThen(`Permanently delete "${item.name}"? This CANNOT be undone.`, async () => {
      deleteMutation.mutate(item);
    });
  };

  const filtered = filter === 'all' ? items : items.filter(i => i.resource_type === filter);

  // #465: the trash was the one list page whose only action was per row.
  const selectedItems = filtered.filter(i => selected.has(selectionKey(i)));
  const allOnPageSelected = filtered.length > 0 && filtered.every(i => selected.has(selectionKey(i)));
  const toggleOne = (item: TrashItem) => setSelected(prev => {
    const next = new Set(prev);
    const key = selectionKey(item);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const toggleAllOnPage = () => setSelected(prev => {
    const next = new Set(prev);
    if (allOnPageSelected) filtered.forEach(i => next.delete(selectionKey(i)));
    else filtered.forEach(i => next.add(selectionKey(i)));
    return next;
  });

  const bulkRestoreMutation = useMutation({
    mutationFn: async (chosen: TrashItem[]) => {
      const results: BulkRestoreResult[] = [];
      // One PATCH per chunk, sequential: each item restores in its own server
      // transaction, and the server caps a request at MAX_BULK_RESTORE.
      for (let start = 0; start < chosen.length; start += BULK_RESTORE_CHUNK) {
        const chunk = chosen.slice(start, start + BULK_RESTORE_CHUNK);
        const res = await fetchJsonOrThrow<{ results?: BulkRestoreResult[] }>('/api/tenant/trash', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: chunk.map(i => ({ id: i.id, resource_type: i.resource_type })) }),
        });
        results.push(...(res.results ?? []));
      }
      return results;
    },
    onSuccess: (results) => {
      const restored = results.filter(r => r.status === 'restored').length;
      const denied = results.filter(r => r.status === 'denied').length;
      const notFound = results.filter(r => r.status === 'not-found').length;
      const failedCount = results.filter(r => r.status === 'failed').length;
      const unresolved = results.length - restored;
      if (unresolved === 0) {
        toast.success(`${restored} item${restored === 1 ? '' : 's'} restored`);
      } else {
        const parts = [`${restored} restored`, `${unresolved} not restored`];
        if (denied) parts.push(`${denied} denied`);
        if (notFound) parts.push(`${notFound} not found`);
        if (failedCount) parts.push(`${failedCount} failed`);
        toast.error(parts.join(' · '));
      }
      // Keep only what did not restore, so a retry is one click.
      const unresolvedKeys = new Set(results.filter(r => r.status !== 'restored').map(r => `${r.resource_type}:${r.id}`));
      setSelected(prev => new Set([...prev].filter(k => unresolvedKeys.has(k))));
      load();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const bulkRestoring = bulkRestoreMutation.isPending;
  const bulkRestore = async () => {
    if (!selectedItems.length) return;
    await confirmThen(
      `Restore ${selectedItems.length} selected item${selectedItems.length === 1 ? '' : 's'}?`,
      async () => { bulkRestoreMutation.mutate(selectedItems); },
      'danger_only',
      'Restore',
    );
  };

  return (
    <div className="max-w-[1600px] mx-auto space-y-5 animate-fade-in">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-lg font-bold flex items-center gap-2"><Trash2 className="w-5 h-5" />Trash</h1>
          <p className="text-sm text-muted-foreground">Deleted items are kept for 30 days before permanent deletion</p>
        </div>
      </div>

      {/* Info banner */}
      <div className="flex items-start gap-3 p-4 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-xl">
        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <div className="text-sm text-amber-700 dark:text-amber-400">
          <p className="font-medium">Items in trash are not permanently deleted yet</p>
          <p className="text-xs mt-0.5 opacity-75">Everything moved to trash stays here for 30 days. Click "Restore" to bring anything back. After 30 days items are automatically purged.</p>
        </div>
      </div>

      {/* Kept rows, refused refresh: the list stays and says what it may not show. */}
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the trash below is the last read: ${reason}. Something you just restored or deleted forever is still listed the way it was.`}
          onRetry={() => void refetch()}
        />
      )}

      {/* Type filter tabs */}
      <div className="flex rounded-xl border border-border bg-muted/20 p-1 w-fit max-w-full overflow-x-auto gap-0.5">
        {['all', 'contact', 'deal', 'task', 'company'].map(t => (
          <button key={t} onClick={() => { setFilter(t); setSelected(new Set()); }}
            className={cn('px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors shrink-0 whitespace-nowrap',
              filter === t ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground')}>
            {t === 'all'
              ? `All (${failed ? '—' : items.length})`
              : `${t}s (${failed ? '—' : items.filter(i => i.resource_type === t).length})`}
          </button>
        ))}
      </div>

      {/* Items list */}
      {loading ? (
        <div className="admin-card divide-y divide-border animate-pulse">
          {[...Array(4)].map((_,i) => (
            <div key={i} className="flex items-center gap-4 p-4">
              <div className="w-8 h-8 bg-muted rounded-xl shrink-0" />
              <div className="flex-1 space-y-2"><div className="h-4 w-48 bg-muted rounded" /><div className="h-3 w-32 bg-muted rounded" /></div>
            </div>
          ))}
        </div>
      ) : !filtered.length ? (
        failed ? (
          // #2829: "Trash is empty" reads as "the retention sweep had nothing to
          // purge". A failed read never looked at the tombstones. The filter tabs
          // keep their own sentence — a miss there is honest, as on the KB page.
          <div className="admin-card p-5"><InlineErrorState message={`Could not load the trash — this is a failed request, not an empty one. ${reason}`} onRetry={() => void refetch()} /></div>
        ) : (
        <div className="admin-card py-16 text-center">
          <Trash2 className="w-12 h-12 text-muted-foreground/20 mx-auto mb-4" />
          <p className="font-semibold">Trash is empty</p>
          <p className="text-sm text-muted-foreground mt-1">
            {filter === 'all' ? 'Nothing has been deleted yet' : `No deleted ${filter}s`}
          </p>
        </div>
        )
      ) : (
        <div className="admin-card overflow-hidden divide-y divide-border">
          {/* #465: select-all for the rows on this page (the filtered view). */}
          <div className="flex items-center gap-3 px-4 py-2 border-b border-border bg-muted/20">
            <button
              onClick={toggleAllOnPage}
              aria-label={allOnPageSelected ? 'Deselect all items on this page' : 'Select all items on this page'}
              aria-pressed={allOnPageSelected}
              className={cn(
                'w-5 h-5 rounded border-2 flex items-center justify-center transition-all shrink-0',
                allOnPageSelected ? 'bg-violet-600 border-violet-600' : 'border-muted-foreground/30 hover:border-violet-400',
              )}
            >
              {allOnPageSelected && <Check className="w-3 h-3 text-white" />}
            </button>
            <span className="text-xs text-muted-foreground font-medium">
              {selectedItems.length > 0
                ? `${selectedItems.length} of ${filtered.length} selected`
                : `${filtered.length} item${filtered.length === 1 ? '' : 's'} on this page`}
            </span>
          </div>
          {filtered.map(item => {
            const cfg = TYPE_CONFIG[item.resource_type] ?? { label: 'Contact', color: 'text-violet-600 bg-violet-100 dark:bg-violet-900/20 dark:text-violet-400' };
            const urgent = item.days_remaining <= 3;
            const isSelected = selected.has(selectionKey(item));
            return (
              <div key={selectionKey(item)} className={cn('flex items-center gap-4 p-4 hover:bg-accent/20 transition-colors', urgent && 'bg-red-50/50 dark:bg-red-950/10', isSelected && 'bg-violet-50 dark:bg-violet-950/10')}>
                <button
                  onClick={() => toggleOne(item)}
                  aria-label={`Select ${item.name}`}
                  aria-pressed={isSelected}
                  className={cn(
                    'w-5 h-5 rounded border-2 flex items-center justify-center transition-all shrink-0',
                    isSelected ? 'bg-violet-600 border-violet-600' : 'border-muted-foreground/30 hover:border-violet-400',
                  )}
                >
                  {isSelected && <Check className="w-3 h-3 text-white" />}
                </button>
                <span className={cn('text-[10px] font-bold px-2 py-1 rounded-full shrink-0', cfg.color)}>
                  {cfg.label}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{item.name}</p>
                  <div className="flex items-center gap-3 mt-0.5">
                    {item.extra && <span className="text-xs text-muted-foreground capitalize">{item.extra}</span>}
                    {item.email && <span className="text-xs text-muted-foreground">{item.email}</span>}
                    <span className="text-xs text-muted-foreground flex items-center gap-1">
                      <Clock className="w-3 h-3" />Deleted {formatRelativeTime(item.deleted_at)}
                    </span>
                  </div>
                </div>
                <div className={cn('shrink-0 flex items-center gap-1.5 text-xs font-medium', urgent ? 'text-red-500' : 'text-muted-foreground')}>
                  <Clock className="w-3 h-3" />
                  {urgent
                    ? item.days_remaining === 0 ? 'Expires today!' : `${item.days_remaining}d left`
                    : `${item.days_remaining} days left`}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button onClick={() => restore(item)} disabled={restoring === item.id}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors">
                    <RotateCcw className={cn('w-3 h-3', restoring === item.id && 'animate-spin')} />
                    {restoring === item.id ? 'Restoring...' : 'Restore'}
                  </button>
                  <button onClick={() => permanentDelete(item)} disabled={deleting === item.id}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-border hover:border-red-300 hover:text-red-500 dark:hover:border-red-700 text-xs text-muted-foreground disabled:opacity-50 transition-colors">
                    <X className="w-3 h-3" />
                    {deleting === item.id ? '...' : 'Delete forever'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <BulkActionBar
        selectedCount={selectedItems.length}
        onClear={() => setSelected(new Set())}
        actions={[
          {
            label: `Restore ${selectedItems.length}`,
            icon: RotateCcw,
            onClick: () => void bulkRestore(),
            disabled: bulkRestoring,
          },
        ]}
      />
    </div>
  );
}
