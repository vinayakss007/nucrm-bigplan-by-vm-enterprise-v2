/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useCallback, useMemo, useRef, useId } from 'react';
import { useFocusTrap, useFocusRestore, useEscapeKey } from '@/lib/a11y';
import { useDebounce } from '@/lib/react/optimizations';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { EmptyState } from '@/components/shared/empty-state';
import { LifeBuoy, Plus, Search, Clock, CheckCircle2, AlertCircle, User, MessageSquare, ChevronRight, Inbox, Columns, Trash2, ArrowUpCircle } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import toast from 'react-hot-toast';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Pagination from '@/components/tenant/pagination';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import { BulkActionBar } from '@/components/ui/bulk-action-bar';
import { PromptDialog } from '@/components/ui/prompt-dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { RecordPicker } from '@/components/tenant/record-picker';
import { useOpenCreateParam } from '@/hooks/use-open-create-param';
import { useCompanyFilter, CompanyFilterChip } from '@/components/tenant/company-filter';
import { UnconfirmedTicketBadge } from '@/components/tenant/tickets/unconfirmed-badge';

interface Ticket {
  id: string;
  subject: string;
  body: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  category: string;
  createdAt: string;
  unconfirmed?: boolean; // anonymous public ticket awaiting email confirmation (#5446)
  firstName: string | null;
  lastName: string | null;
  assignedName: string | null;
}

const limit = 50;
export default function TicketsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 250);
  const [showCreate, setShowCreate] = useState(false);
  useOpenCreateParam(() => setShowCreate(true)); // header "+ New → Ticket" (?action=create)
  const [offset, setOffset] = useState(0);
  const companyFilter = useCompanyFilter(); // ?company_id= from the company page; the API narrows by it
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showPriorityDialog, setShowPriorityDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);

  // #1328: list via TanStack Query (was raw fetch + useEffect + AbortController).
  // filter/search/offset are part of the key so each view caches independently.
  const ticketsParams = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (filter === 'unconfirmed') ticketsParams.set('confirmation', 'unconfirmed');
  else if (filter !== 'all') ticketsParams.set('status', filter);
  if (debouncedSearch) ticketsParams.set('q', debouncedSearch);
  if (companyFilter.companyId) ticketsParams.set('company_id', companyFilter.companyId);
  const TICKETS_QUERY = ['tenant', 'tickets', { filter, search: debouncedSearch, offset, company: companyFilter.companyId }] as const;
  const { data: ticketsResp, isLoading: queryLoading, error: ticketsError, refetch: refetchTickets } = useApiQuery<{ data?: Ticket[]; total?: number }>(
    TICKETS_QUERY,
    `/api/tenant/tickets?${ticketsParams}`,
    { enabled: companyFilter.ready }, // no unfiltered read before the URL is known
  );
  const loading = queryLoading || !companyFilter.ready;
  const tickets: Ticket[] = useMemo(() => ticketsResp?.data ?? [], [ticketsResp]);
  const total = ticketsResp?.total ?? 0;

  // #2872: bulk status/priority/delete and the create modal each end in
  // invalidateQueries(['tenant','tickets']), a prefix that matches this view's key
  // {filter, search, offset} — so the flag is normally set over the rows still on
  // screen, and the list branch answered that with an outage and no rows at all. The
  // filter, search and offset are in the key and in the URL (the server narrows them,
  // not the page), so a tab nobody has opened is a read that never answered, while the
  // view the operator came from still holds its rows.
  const failed = Boolean(ticketsError) && !ticketsResp;
  const stale = Boolean(ticketsError) && Boolean(ticketsResp);
  const reason = ticketsError?.message || 'no response from the server';

  // Invalidate every tickets view (any filter/search/offset) after a mutation.
  const loadTickets = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['tenant', 'tickets'] }),
    [queryClient],
  );

  useEffect(() => { setSelectedIds(new Set()); }, [filter, search, offset]);
  useEffect(() => { setSelectedIds(new Set()); }, [companyFilter.companyId]); // the chip's remove changes the view too

  const toggleOne = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAllOnPage = useCallback(() => {
    setSelectedIds(prev => {
      if (prev.size === tickets.length) return new Set();
      return new Set(tickets.map(t => t.id));
    });
  }, [tickets]);

  const allOnPageSelected = tickets.length > 0 && tickets.every(t => selectedIds.has(t.id));

  const bulkActionMutation = useMutation({
    mutationFn: async ({ action, payload }: { action: string; payload?: Record<string, unknown> }) => {
      const ids = Array.from(selectedIds);
      const data = await fetchJsonOrThrow<{ affected?: number; skipped?: number }>('/api/tenant/tickets/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket_ids: ids, action, payload }),
      });
      return {
        affected: data.affected as number | undefined,
        skipped: data.skipped as number | undefined,
        count: ids.length,
      };
    },
    onSuccess: ({ affected, skipped, count }) => {
      // #3407: the status action skips tickets whose state cannot move to the
      // target (e.g. Resolve on a closed ticket), so `affected` can be lower
      // than the selection. `??`, not `||`, or a fully skipped batch would
      // report the whole selection as updated.
      const updated = affected ?? count;
      toast.success(
        `${updated} ticket(s) updated${skipped ? `; ${skipped} skipped (not eligible)` : ''}`,
      );
      setSelectedIds(new Set());
      loadTickets();
    },
    onError: (err: Error) => toast.error(err.message || 'Bulk action failed'),
  });

  const bulkAction = useCallback((action: string, payload?: Record<string, unknown>) => {
    if (!selectedIds.size) return;
    bulkActionMutation.mutate({ action, payload });
  }, [selectedIds, bulkActionMutation]);

  const filtered = tickets;

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'open': return 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400';
      case 'in_progress': return 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400';
      case 'resolved': return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400';
      default: return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-400';
    }
  };

  const getPriorityColor = (prio: string) => {
    switch (prio) {
      case 'urgent': return 'text-red-600 font-bold';
      case 'high': return 'text-orange-600';
      default: return 'text-muted-foreground';
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <LifeBuoy className="w-6 h-6 text-violet-600" />
            Helpdesk
          </h1>
          <p className="text-muted-foreground text-sm mt-0.5">Manage customer support requests and issues.</p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/tenant/tickets/kanban" className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent transition-all">
            <Columns className="w-4 h-4" />
            <span className="hidden sm:inline">Kanban</span>
          </Link>
          <button
            onClick={() => setShowCreate(true)}
            className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold transition-all shadow-sm"
          >
            <Plus className="w-4 h-4" />
            New Ticket
          </button>
        </div>
      </div>

      <CompanyFilterChip filter={companyFilter} />

      {/* Stats summary — all four reduce the page's rows, so an unread list dashes them
          rather than reporting the tenant as having no open or no urgent tickets. */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: 'Open', value: failed ? '—' : tickets.filter(t => t.status === 'open').length, icon: Inbox, color: 'text-blue-600' },
          { label: 'In Progress', value: failed ? '—' : tickets.filter(t => t.status === 'in_progress').length, icon: Clock, color: 'text-amber-600' },
          { label: 'Resolved', value: failed ? '—' : tickets.filter(t => t.status === 'resolved').length, icon: CheckCircle2, color: 'text-emerald-600' },
          { label: 'Urgent', value: failed ? '—' : tickets.filter(t => t.priority === 'urgent').length, icon: AlertCircle, color: 'text-red-600' },
        ].map(s => (
          <div key={s.label} className="bg-card border border-border p-4 rounded-2xl shadow-sm">
            <div className="flex items-center gap-3">
              <div className={cn("p-2 rounded-lg bg-muted/50", s.color)}>
                <s.icon className={cn("w-5 h-5", s.color)} />
              </div>
              <div>
                <p className="text-2xl font-bold">{s.value}</p>
                <p className="text-xs text-muted-foreground font-medium">{s.label}</p>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Filters & Search */}
      <div className="flex flex-col md:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input aria-label="Search tickets by subject or customer"
            type="text"
            placeholder="Search tickets by subject or customer..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-border bg-card focus:outline-none focus:ring-2 focus:ring-violet-500/20 focus:border-violet-500 transition-all text-sm"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {['all', 'open', 'in_progress', 'resolved', 'unconfirmed'].map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={cn(
                "px-4 py-2.5 rounded-xl text-sm font-medium border transition-all capitalize",
                filter === f
                  ? "bg-violet-600 border-violet-600 text-white"
                  : "bg-card border-border text-muted-foreground hover:bg-accent"
              )}
            >
              {f.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the tickets below are the last read: ${reason}. A ticket you just created, or a bulk status, priority or delete you just applied, may not be reflected here — the four counts above are the ones this kept page yields.`}
          onRetry={refetchTickets}
        />
      )}

      {/* Tickets List */}
      <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-sm">
        {loading ? (
          <div className="p-4">
            <ListSkeleton />
          </div>
        ) : failed ? (
          <div className="p-4">
            <InlineErrorState message={`Failed to load tickets: ${reason}`} onRetry={refetchTickets} />
          </div>
        ) : filtered.length === 0 ? (
          search || filter !== 'all' ? (
            <EmptyState type="search" title="No tickets found" description="No ticket matches this search or status." actionLabel="Clear filters" onAction={() => { setSearch(''); setFilter('all'); }} />
          ) : (
            <EmptyState icon={LifeBuoy} title="No tickets found" description="When a customer reports an issue, log it here so it gets an owner and a deadline." actionLabel="Create ticket" onAction={() => setShowCreate(true)} />
          )
        ) : (
          <>
            {/* Select all bar */}
            <div className="flex items-center gap-3 px-4 py-2 border-b border-border bg-muted/20">
              <button
                onClick={toggleAllOnPage}
                aria-label="Select all tickets on this page"
                aria-pressed={allOnPageSelected}
                className={cn(
                  "w-5 h-5 rounded border-2 flex items-center justify-center transition-all shrink-0",
                  allOnPageSelected
                    ? "bg-violet-600 border-violet-600"
                    : "border-muted-foreground/30 hover:border-violet-400"
                )}
              >
                {allOnPageSelected && <CheckCircle2 className="w-3 h-3 text-white" />}
              </button>
              <span className="text-xs text-muted-foreground font-medium">
                {selectedIds.size > 0
                  ? `${selectedIds.size} of ${total} selected`
                  : `${tickets.length} tickets on this page`}
              </span>
            </div>

            <div className="divide-y divide-border">
              {filtered.map(ticket => (
                <div key={ticket.id} className={cn(
                  "p-4 hover:bg-accent/50 transition-colors group",
                  selectedIds.has(ticket.id) && "bg-violet-50 dark:bg-violet-950/10"
                )}>
                  <div className="flex items-start gap-3">
                    <button
                      onClick={() => toggleOne(ticket.id)} aria-label={`Select ticket ${ticket.subject}`} aria-pressed={selectedIds.has(ticket.id)}
                      className={cn(
                        "w-5 h-5 mt-0.5 rounded border-2 flex items-center justify-center transition-all shrink-0",
                        selectedIds.has(ticket.id)
                          ? "bg-violet-600 border-violet-600"
                          : "border-muted-foreground/30 hover:border-violet-400"
                      )}
                    >
                      {selectedIds.has(ticket.id) && <CheckCircle2 className="w-3 h-3 text-white" />}
                    </button>
                    <div role="button" tabIndex={0} aria-label={`View ticket ${ticket.subject}`} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); router.push(`/tenant/tickets/${ticket.id}`); } }} className="flex-1 min-w-0 cursor-pointer" onClick={() => router.push(`/tenant/tickets/${ticket.id}`)}>
                      <div className="flex items-center gap-2 mb-1">
                        <span className={cn("text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full", getStatusColor(ticket.status))}>
                          {ticket.status.replace('_', ' ')}
                        </span>
                        <span className={cn("text-[11px] font-bold uppercase tracking-wider", getPriorityColor(ticket.priority))}>
                          {ticket.priority}
                        </span>
                        {ticket.unconfirmed && <UnconfirmedTicketBadge />}
                        <span className="text-xs text-muted-foreground">• {ticket.category}</span>
                      </div>
                      <h3 className="font-semibold text-sm truncate group-hover:text-violet-600 transition-colors">
                        {ticket.subject}
                      </h3>
                      <div className="flex items-center gap-4 mt-2">
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <User className="w-3 h-3" />
                          {ticket.firstName ? `${ticket.firstName} ${ticket.lastName || ''}` : 'System'}
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <MessageSquare className="w-3 h-3" />
                          {ticket.assignedName ? `Assigned: ${ticket.assignedName}` : 'Unassigned'}
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Clock className="w-3 h-3" />
                          {formatDate(ticket.createdAt)}
                        </div>
                      </div>
                    </div>
                    <button
                      onClick={() => router.push(`/tenant/tickets/${ticket.id}`)} aria-hidden="true" tabIndex={-1}
                      className="p-2 rounded-lg hover:bg-muted text-muted-foreground max-md:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 transition-all"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="px-4 py-2 border-t border-border">
              <Pagination total={total} offset={offset} limit={limit} onChange={setOffset} />
            </div>
          </>
        )}
      </div>

      {/* Module Upsell — gated on the bare flag, not only `failed`: a page whose refresh
          was just refused gets no marketing claim on top of its own caveat. */}
      {!loading && !ticketsError && tickets.length === 0 && filter === 'all' && !search && (
        <div className="bg-violet-50 dark:bg-violet-950/20 border border-violet-100 dark:border-violet-900/50 p-6 rounded-2xl flex flex-col items-center text-center">
          <div className="w-12 h-12 bg-white dark:bg-violet-900 rounded-xl shadow-sm flex items-center justify-center mb-4">
            <CheckCircle2 className="w-6 h-6 text-violet-600" />
          </div>
          <h3 className="font-bold text-violet-900 dark:text-violet-400">Want to automate support?</h3>
          <p className="text-sm text-violet-800/70 dark:text-violet-400/70 max-w-sm mt-1">
            Connect your WhatsApp or add a support widget to your site to create tickets automatically.
          </p>
          <Link href="/tenant/modules" className="mt-4 text-sm font-bold text-violet-600 hover:underline">
            View Modules →
          </Link>
        </div>
      )}

      {/* Bulk Action Bar */}
      <BulkActionBar
        selectedCount={selectedIds.size}
        onClear={() => setSelectedIds(new Set())}
        actions={[
          { label: 'Mark Open', icon: Inbox, onClick: () => bulkAction('status', { status: 'open' }) },
          { label: 'In Progress', icon: Clock, onClick: () => bulkAction('status', { status: 'in_progress' }) },
          { label: 'Resolve', icon: CheckCircle2, onClick: () => bulkAction('status', { status: 'resolved' }) },
          { label: 'Close', icon: CheckCircle2, onClick: () => bulkAction('status', { status: 'closed' }) },
          { label: 'Priority', icon: ArrowUpCircle, onClick: () => setShowPriorityDialog(true) },
          { label: 'Delete', icon: Trash2, variant: 'danger' as const, onClick: () => setShowDeleteDialog(true) },
        ]}
      />

      {/* Themed priority prompt (#1114): replaces native prompt() */}
      <PromptDialog
        open={showPriorityDialog}
        onOpenChange={setShowPriorityDialog}
        title="Set Priority"
        message="Enter a priority: low, medium, high, or urgent."
        placeholder="medium"
        confirmLabel="Apply"
        validate={(v) => ['low', 'medium', 'high', 'urgent'].includes(v.toLowerCase())}
        invalidMessage="Priority must be one of: low, medium, high, urgent"
        onConfirm={(v) => bulkAction('priority', { priority: v.toLowerCase() })}
      />

      {/* Themed delete confirmation (#1114): replaces native confirm() */}
      <ConfirmDialog
        open={showDeleteDialog}
        onOpenChange={setShowDeleteDialog}
        title="Delete tickets"
        message={`Delete ${selectedIds.size} ticket(s)? This action cannot be undone.`}
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() => bulkAction('delete')}
      />

      {/* Create Ticket Modal */}
      {showCreate && <TicketCreateModal onClose={() => setShowCreate(false)} onCreated={() => { setShowCreate(false); loadTickets(); }} />}
    </div>
  );
}

function TicketCreateModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState(() => ({ subject: '', body: '', priority: 'medium', category: 'other', contact_id: new URLSearchParams(window.location.search).get('contact_id') ?? '' })); // the contact page's "+ New ticket"
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.subject.trim()) { toast.error('Subject is required'); return; }
    setSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, contact_id: form.contact_id || undefined }),
      });
      toast.success('Ticket created'); onCreated();
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Failed to create ticket'); }
    setSaving(false);
  };

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={close} />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="relative bg-card border border-border rounded-2xl shadow-2xl w-full max-w-lg animate-scale-in">
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h2 id={titleId} className="font-semibold">New Ticket</h2>
          <button onClick={close} aria-label="Close new ticket" className="min-h-11 min-w-11 rounded-lg hover:bg-accent flex items-center justify-center text-muted-foreground">✕</button>
        </div>
        <form onSubmit={create} className="p-5 space-y-4">
          <div>
            <label htmlFor="tk-subject" className="block text-xs font-medium text-muted-foreground mb-1">Subject *</label>
            <input id="tk-subject" required value={form.subject} onChange={e => setForm(p => ({ ...p, subject: e.target.value }))} className={inp} placeholder="Brief description of the issue" />
          </div>
          <div>
            <span className="block text-xs font-medium text-muted-foreground mb-1">Customer (contact)</span>
            <RecordPicker kind="contact" value={form.contact_id} onChange={(id) => setForm(p => ({ ...p, contact_id: id }))} placeholder="Link a contact (optional)…" />
            <p className="text-[11px] text-muted-foreground mt-1">Without a contact the ticket has no customer history or email to reply to.</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tk-priority" className="block text-xs font-medium text-muted-foreground mb-1">Priority</label>
              <select id="tk-priority" value={form.priority} onChange={e => setForm(p => ({ ...p, priority: e.target.value }))} className={inp}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
            <div>
              <label htmlFor="tk-category" className="block text-xs font-medium text-muted-foreground mb-1">Category</label>
              <select id="tk-category" value={form.category} onChange={e => setForm(p => ({ ...p, category: e.target.value }))} className={inp}>
                <option value="bug">Bug Report</option>
                <option value="feature">Feature Request</option>
                <option value="billing">Billing</option>
                <option value="account">Account</option>
                <option value="other">Other</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="tk-description" className="block text-xs font-medium text-muted-foreground mb-1">Description</label>
            <textarea id="tk-description" rows={4} value={form.body} onChange={e => setForm(p => ({ ...p, body: e.target.value }))} className={inp} placeholder="Describe the issue in detail..." />
          </div>
          <div className="flex gap-3 pt-1">
            <button type="button" onClick={close} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">
              {saving ? 'Creating...' : 'Create Ticket'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
