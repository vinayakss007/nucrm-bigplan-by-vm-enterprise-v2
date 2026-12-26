/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import Link from 'next/link';
import { ListChecks, Calendar, AlertCircle, Plus, CheckCircle, Trash2 } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import toast from 'react-hot-toast';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { RecordPicker } from '@/components/tenant/record-picker';

interface FollowUp {
  id: string;
  title: string;
  description: string | null;
  dueDate: string;
  status: string;
  missedDays: number | null;
  autoAiEnabled: boolean | null;
  completedAt: string | null;
  contactName: string | null;
  leadName: string | null;
  assigneeName: string | null;
}

interface FollowUpsResponse { data?: FollowUp[]; total?: number }

const limit = 20;

export default function FollowUpsPage() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [offset, setOffset] = useState(0);
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({ title: '', description: '', dueDate: '', contact_id: '', lead_id: '', deal_id: '' });

  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (statusFilter) params.set('status', statusFilter);

  // #1328: list via TanStack Query (was raw fetch + useEffect + AbortController).
  // The query key includes the filter/offset so changing either refetches and
  // caches per-view automatically.
  const FOLLOWUPS_QUERY = ['tenant', 'follow-ups', { statusFilter, offset }] as const;
  const { data: json, isLoading: loading, error: queryError, refetch: refetchFollowUps } = useApiQuery<FollowUpsResponse>(
    FOLLOWUPS_QUERY,
    `/api/tenant/follow-ups?${params}`,
  );
  const data: FollowUp[] = json?.data ?? [];
  const total = json?.total ?? 0;
  // #2872: this one flag was doing two jobs. TanStack Query keeps `json` when a
  // revalidation of a view that already answered fails, and `reload()` after Mark
  // complete / Delete invalidates every follow-ups view — so a refused refresh took
  // the rows, the `Showing … of N` line and the pager off the screen and reported
  // that nothing had loaded. The key carries {statusFilter, offset}, so a filter the
  // operator has never opened is a read that never answered while the view they came
  // from still holds its rows — the two arms are reachable from the same page.
  const failed = Boolean(queryError) && !json;
  const stale = Boolean(queryError) && Boolean(json);
  const reason = queryError?.message || 'no response from the server';
  const error = failed ? `Failed to load follow-ups: ${reason}` : null;
  useEffect(() => { if (queryError) toast.error('Failed to load follow-ups'); }, [queryError]);

  useEffect(() => { setOffset(0); }, [statusFilter]);

  const totalPages = Math.ceil(total / limit);
  const currentPage = Math.floor(offset / limit) + 1;

  // Invalidate every follow-ups view (any filter/offset) after a mutation.
  const reload = () => queryClient.invalidateQueries({ queryKey: ['tenant', 'follow-ups'] });

  const createFollowUp = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/tenant/follow-ups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: createForm.title,
          description: createForm.description || undefined,
          due_date: createForm.dueDate || undefined,
          contact_id: createForm.contact_id || undefined,
          lead_id: createForm.lead_id || undefined,
          deal_id: createForm.deal_id || undefined,
        }),
      });
    },
    onSuccess: () => {
      toast.success('Follow-up created');
      setShowCreate(false);
      setCreateForm({ title: '', description: '', dueDate: '', contact_id: '', lead_id: '', deal_id: '' });
      setOffset(0);
      reload();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to create follow-up'),
  });
  const saving = createFollowUp.isPending;

  function handleCreate() {
    if (!createForm.title.trim()) return;
    createFollowUp.mutate();
  }

  const completeFollowUp = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/follow-ups/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed' }),
      });
    },
    onSuccess: () => { toast.success('Marked as complete'); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to complete follow-up'),
  });

  function handleComplete(id: string) {
    completeFollowUp.mutate(id);
  }

  const deleteFollowUp = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/follow-ups/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Follow-up deleted'); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete follow-up'),
  });

  async function handleDelete(id: string) {
    await confirmThen('Delete this follow-up?', async () => {
      deleteFollowUp.mutate(id);
    });
  }

  const statusColors: Record<string, string> = {
    pending: 'text-amber-600 bg-amber-50 dark:bg-amber-950/20',
    completed: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-950/20',
    missed: 'text-red-600 bg-red-50 dark:bg-red-950/20',
    cancelled: 'text-muted-foreground bg-muted',
  };

  return (
    <div className="max-w-5xl mx-auto py-6 px-4 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <ListChecks className="w-5 h-5" /> Follow-Ups
          </h1>
          <p className="text-sm text-muted-foreground mt-1">Manage your follow-up tasks</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => setShowCreate(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-medium hover:bg-violet-700 transition-colors"
          >
            <Plus className="w-4 h-4" /> New Follow-up
          </button>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-border bg-background text-sm"
          >
            <option value="">All Status</option>
            <option value="pending">Pending</option>
            <option value="completed">Completed</option>
            <option value="missed">Missed</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <Link
            href="/tenant/follow-ups/missed"
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-red-50 dark:bg-red-950/20 text-red-600 text-sm font-medium hover:bg-red-100 dark:hover:bg-red-950/40 transition-colors"
          >
            <AlertCircle className="w-4 h-4" /> Missed
          </Link>
        </div>
      </div>

      {loading && (
        <div className="space-y-3">
          {[1,2,3].map(i => (
            <div key={i} className="admin-card p-4 animate-pulse">
              <div className="skeleton-shimmer h-4 w-48 rounded mb-2" />
              <div className="skeleton-shimmer h-3 w-32 rounded" />
            </div>
          ))}
        </div>
      )}

      {error && (
        <InlineErrorState message={error} onRetry={refetchFollowUps} />
      )}

      {stale && (
        // Refused refresh, not a missing read: the rows below are the answer this
        // view already gave. The count and the page arithmetic come off the same
        // unread read, and PATCH/DELETE re-read the row server-side by id + tenant
        // and 404 on the way, so the row buttons stay attached to rows on screen.
        <InlineErrorState
          message={`Could not refresh, so the follow-ups below are the last read: ${reason}. One completed or deleted elsewhere since this was fetched is still listed here with its Mark complete and Delete buttons, and "of ${total}" is the count from before — page on and you can land past the real end.`}
          onRetry={refetchFollowUps}
        />
      )}

      {!loading && !error && data.length === 0 && (
        <div className="admin-card p-6 sm:p-8 text-center">
          <ListChecks className="w-8 h-8 text-muted-foreground/40 mx-auto mb-3" />
          <p className="text-sm font-medium text-muted-foreground">No follow-ups found</p>
          <p className="text-xs text-muted-foreground/60 mt-1">
            {statusFilter ? 'Try changing the status filter' : 'Create a follow-up from a contact or deal'}
          </p>
        </div>
      )}

      {!loading && !error && data.length > 0 && (
        <>
          <div className="space-y-2">
            {data.map((fu) => (
              <div key={fu.id} className="admin-card p-4 hover:border-violet-200 dark:hover:border-violet-800 transition-colors">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold truncate">{fu.title}</p>
                    {fu.description && (
                      <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{fu.description}</p>
                    )}
                    <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground/70">
                      {fu.dueDate && (
                        <span className="flex items-center gap-1">
                          <Calendar className="w-3 h-3" />
                          {formatDate(fu.dueDate)}
                        </span>
                      )}
                      {fu.contactName && <span>{fu.contactName}</span>}
                      {fu.leadName && <span>{fu.leadName}</span>}
                      {fu.assigneeName && <span>Assigned to {fu.assigneeName}</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {fu.status !== 'completed' && (
                      <button
                        onClick={() => handleComplete(fu.id)}
                        className="p-1.5 rounded-lg hover:bg-green-50 dark:hover:bg-green-950/20 text-green-600 transition-colors"
                        title="Mark complete"
                      >
                        <CheckCircle className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      onClick={() => handleDelete(fu.id)}
                      className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent hover:border-red-200 hover:bg-red-50 dark:hover:bg-red-950/20 text-red-600 transition-colors ml-2"
                      title="Delete"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                    <span className={cn(
                      'px-2.5 py-1 rounded-lg text-xs font-medium capitalize',
                      statusColors[fu.status] ?? 'bg-muted text-muted-foreground'
                    )}>
                      {fu.status}
                    </span>
                    {fu.missedDays != null && fu.missedDays > 0 && (
                      <span className="text-xs text-red-500 font-medium whitespace-nowrap">
                        {fu.missedDays}d overdue
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between pt-2">
              <p className="text-sm text-muted-foreground">
                Showing {offset + 1}–{Math.min(offset + limit, total)} of {total}
              </p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setOffset(Math.max(0, offset - limit))}
                  disabled={offset === 0}
                  className="px-3 py-1.5 rounded-lg text-sm font-medium border border-border bg-background hover:bg-accent disabled:opacity-40 disabled:pointer-events-none transition-colors"
                >
                  Previous
                </button>
                <span className="text-xs text-muted-foreground px-2">
                  Page {currentPage} of {totalPages}
                </span>
                <button
                  onClick={() => setOffset(offset + limit)}
                  disabled={offset + limit >= total}
                  className="px-3 py-1.5 rounded-lg text-sm font-medium border border-border bg-background hover:bg-accent disabled:opacity-40 disabled:pointer-events-none transition-colors"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New Follow-up</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <label htmlFor="follow-ups-title" className="text-sm font-medium text-foreground block mb-1">Title *</label>
              <input id="follow-ups-title"
                value={createForm.title}
                onChange={(e) => setCreateForm(f => ({ ...f, title: e.target.value }))}
                placeholder="e.g. Follow up on proposal"
                className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
              />
            </div>
            <div>
              <label htmlFor="follow-ups-description" className="text-sm font-medium text-foreground block mb-1">Description</label>
              <textarea id="follow-ups-description"
                value={createForm.description}
                onChange={(e) => setCreateForm(f => ({ ...f, description: e.target.value }))}
                placeholder="Optional details"
                rows={3}
                className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm resize-none"
              />
            </div>
            <div>
              <label htmlFor="follow-ups-due-date" className="text-sm font-medium text-foreground block mb-1">Due Date</label>
              <input id="follow-ups-due-date"
                type="date"
                value={createForm.dueDate}
                onChange={(e) => setCreateForm(f => ({ ...f, dueDate: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
              />
            </div>
            <div>
              <label className="text-sm font-medium text-foreground block mb-1">Link to Contact (optional)</label>
              <RecordPicker
                kind="contact"
                value={createForm.contact_id}
                onChange={(id) => setCreateForm(f => ({ ...f, contact_id: id }))}
                placeholder="Search contacts…"
              />
            </div>
            <div>
              <label className="text-sm font-medium text-foreground block mb-1">Link to Lead (optional)</label>
              <RecordPicker
                kind="lead"
                value={createForm.lead_id}
                onChange={(id) => setCreateForm(f => ({ ...f, lead_id: id }))}
                placeholder="Search leads…"
              />
            </div>
            <div>
              <label className="text-sm font-medium text-foreground block mb-1">Link to Deal (optional)</label>
              <RecordPicker
                kind="deal"
                value={createForm.deal_id}
                onChange={(id) => setCreateForm(f => ({ ...f, deal_id: id }))}
                placeholder="Search deals…"
              />
            </div>
          </div>
          <DialogFooter>
            <button
              onClick={() => setShowCreate(false)}
              className="px-4 py-2 rounded-lg text-sm font-medium border border-border bg-background hover:bg-accent transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleCreate}
              disabled={saving || !createForm.title.trim()}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50 transition-colors"
            >
              {saving ? 'Creating...' : 'Create'}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
