/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/shared/page-header';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Plus, Search, RefreshCw, Calendar, Loader2 } from 'lucide-react';
import { EmptyState } from '@/components/shared/empty-state';
import { cn, formatDate } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { subscriptionPayload } from '@/lib/billing/create-payloads';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { formatMoney } from '@/lib/currency';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

interface Subscription {
  id: string;
  name: string;
  planName: string | null;
  status: string;
  startDate: string;
  currentPeriodEnd: string | null;
  amount: string;
  billingFrequency: string;
  autoRenew: boolean;
}

const statusColors: Record<string, string> = {
  active: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  trialing: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  paused: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  cancelled: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  past_due: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400',
};

const SUBSCRIPTIONS_QUERY = ['tenant', 'subscriptions'] as const;

export default function SubscriptionsPage() {
  const workspaceCurrency = useWorkspaceCurrency(); // summary amounts in the workspace currency, not a literal $
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({
    name: '', planName: '', startDate: new Date().toISOString().split('T')[0],
    currentPeriodEnd: '', amount: '', billingFrequency: 'monthly',
    autoRenew: true, paymentMethod: '', last4: '',
  });

  // #1328: list via TanStack Query (was raw fetch + useEffect).
  const { data, isLoading: loading, error, refetch: refetchSubscriptions } = useApiQuery<{ data?: Subscription[] }>(
    SUBSCRIPTIONS_QUERY,
    '/api/tenant/subscriptions',
  );
  const subscriptions: Subscription[] = data?.data ?? [];
  // #2872: this toast fired from the render body, so a read that fails once kept announcing
  // itself on every keystroke. The stale state this slice introduces is sustained, not a flash
  // — it needs an effect, the way the sibling pages already do it.
  useEffect(() => { if (error) toast.error('Failed to load subscriptions'); }, [error]);

  // #2872: this page invalidates SUBSCRIPTIONS_QUERY after every create, so the error that
  // arrives here is usually a failed *refresh* of a list that is still on screen. `error`
  // alone cannot tell the two apart, and treating a refresh failure like an outage deletes
  // the rows — which is how an operator concludes their subscription vanished.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const createSubscription = useMutation({
    mutationFn: async () => {
      // #3408: canonical client throws on a refused create with the server's message.
      await fetchJsonOrThrow('/api/tenant/subscriptions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subscriptionPayload(form)),
      });
    },
    onSuccess: () => {
      toast.success('Subscription created');
      setShowModal(false);
      setForm({ name: '', planName: '', startDate: new Date().toISOString().split('T')[0], currentPeriodEnd: '', amount: '', billingFrequency: 'monthly', autoRenew: true, paymentMethod: '', last4: '' });
      queryClient.invalidateQueries({ queryKey: SUBSCRIPTIONS_QUERY });
    },
    onError: () => toast.error('Failed to create subscription'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // #1342: reject non-positive / non-numeric amounts before hitting the API.
    const amountNum = Number(form.amount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      toast.error('Amount must be a positive number');
      return;
    }
    createSubscription.mutate();
  };

  const filtered = subscriptions.filter(s => s.name.toLowerCase().includes(search.toLowerCase()));
  const mrr = subscriptions.filter(s => s.status === 'active' && s.billingFrequency === 'monthly').reduce((sum, s) => sum + parseFloat(s.amount), 0);
  const arr = subscriptions.filter(s => s.status === 'active' && s.billingFrequency === 'yearly').reduce((sum, s) => sum + parseFloat(s.amount), 0) * 12 + mrr * 12;

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      <PageHeader icon={RefreshCw} title="Subscriptions" description="Manage recurring subscriptions"
        actions={<>
          <button onClick={() => setShowModal(true)} className="flex items-center gap-2 px-3 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700 text-xs sm:text-sm shrink-0">
            <Plus className="w-4 h-4" /> <span className="hidden sm:inline">New Subscription</span><span className="sm:hidden">New</span>
          </button>
        </>}
      />

      {/* Stats — every number here is computed from the list, so a failed read would report
          this tenant's MRR and ARR as zero (#2829). Unread renders unavailable, not 0.
          #2872: the dash is for an unread list only — a failed refresh still has the rows,
          and printing — above rows we are also counting contradicts the page itself. */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total', value: failed ? '—' : subscriptions.length, color: '' },
          { label: 'Active', value: failed ? '—' : subscriptions.filter(s => s.status === 'active').length, color: 'text-green-600' },
          { label: 'MRR', value: failed ? '—' : formatMoney(mrr, workspaceCurrency), color: 'text-violet-600' },
          { label: 'ARR', value: failed ? '—' : formatMoney(arr, workspaceCurrency), color: 'text-indigo-600' },
        ].map(s => (
          <div key={s.label} className="admin-card p-3">
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className={cn('text-lg sm:text-xl font-bold', s.color)}>{s.value}</p>
          </div>
        ))}
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <input aria-label="Search subscriptions" type="text" placeholder="Search subscriptions..." value={search} onChange={(e) => setSearch(e.target.value)}
          className="w-full pl-10 pr-4 py-2 border border-border rounded-lg bg-card text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" />
      </div>

      {/* Cards Grid */}
      {stale && (
        <InlineErrorState
          className="mb-1.5"
          message={`Could not refresh the subscriptions, so the cards below are the last read: ${reason}`}
          onRetry={refetchSubscriptions}
        />
      )}
      {loading ? (
        <div className="flex items-center justify-center py-12 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading subscriptions...</div>
      ) : failed ? (
        <InlineErrorState message={`Failed to load subscriptions: ${reason}`} onRetry={refetchSubscriptions} />
      ) : filtered.length === 0 ? (
        // #2872: rows exist but the search or filters hide them, so this is not the "none yet" state.
        subscriptions.length > 0 ? (
          <EmptyState type="search" title={`No subscription matches “${search}”`} description={`${subscriptions.length} ${subscriptions.length === 1 ? 'subscription is' : 'subscriptions are'} hidden by your search or filters.`} actionLabel="Clear search" onAction={() => { setSearch(''); }} />
        ) : (
          <EmptyState icon={RefreshCw} title="No subscriptions found" description="Add a subscription to track recurring revenue." actionLabel="New subscription" onAction={() => setShowModal(true)} />
        )
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filtered.map((sub) => (
            <Link key={sub.id} href={`/tenant/subscriptions/${sub.id}`} className="admin-card p-4 hover:border-violet-300 transition-all block">
              <div className="flex items-start justify-between mb-3">
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold text-sm truncate">{sub.name}</h3>
                  <p className="text-xs text-muted-foreground">{sub.planName || sub.billingFrequency}</p>
                </div>
                <span className={`px-2 py-1 text-[11px] rounded-full font-medium shrink-0 ml-2 ${statusColors[sub.status]}`}>{sub.status}</span>
              </div>
              <p className="text-xl font-bold text-violet-600 mb-3">{formatMoney(sub.amount, workspaceCurrency)}<span className="text-xs text-muted-foreground font-normal">/{sub.billingFrequency}</span></p>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="flex items-center gap-1"><Calendar className="w-3 h-3 shrink-0" /> {formatDate(sub.startDate)}</span>
                {sub.autoRenew && <span className="flex items-center gap-1 text-green-600"><RefreshCw className="w-3 h-3 shrink-0" /> Auto-renew</span>}
              </div>
            </Link>
          ))}
        </div>
      )}

      {/* Modal */}
      <Dialog open={showModal} onOpenChange={(open) => { if (!open) setShowModal(false); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto p-0 gap-0">
            <DialogHeader className="p-4 border-b">
              <DialogTitle className="text-base sm:text-lg">New Subscription</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSubmit} className="p-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="subl-name" className="block text-sm font-medium mb-1">Name *</label>
                  <input id="subl-name" type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
                <div>
                  <label htmlFor="subl-plan-name" className="block text-sm font-medium mb-1">Plan Name</label>
                  <input id="subl-plan-name" type="text" value={form.planName} onChange={(e) => setForm({ ...form, planName: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="subl-start-date" className="block text-sm font-medium mb-1">Start Date *</label>
                  <input id="subl-start-date" type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} required
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
                <div>
                  <label htmlFor="subl-period-end" className="block text-sm font-medium mb-1">Period End</label>
                  <input id="subl-period-end" type="date" value={form.currentPeriodEnd} onChange={(e) => setForm({ ...form, currentPeriodEnd: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="subl-amount" className="block text-sm font-medium mb-1">Amount *</label>
                  <input id="subl-amount" type="number" step="0.01" min="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
                <div>
                  <label htmlFor="subl-frequency" className="block text-sm font-medium mb-1">Frequency *</label>
                  <select id="subl-frequency" value={form.billingFrequency} onChange={(e) => setForm({ ...form, billingFrequency: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm">
                    <option value="monthly">Monthly</option>
                    <option value="yearly">Yearly</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input id="subl-auto-renew" type="checkbox" checked={form.autoRenew} onChange={(e) => setForm({ ...form, autoRenew: e.target.checked })}
                  className="w-4 h-4" />
                <label htmlFor="subl-auto-renew" className="text-sm">Auto-renew enabled</label>
              </div>
              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="flex-1 px-4 py-2 border border-border rounded-lg text-sm font-medium hover:bg-accent">Cancel</button>
                <button type="submit" className="flex-1 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-semibold hover:bg-violet-700">Create</button>
              </div>
            </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
