/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import Link from 'next/link';
import { ArrowLeft, Edit2, Save, X, Calendar, DollarSign, CreditCard, RefreshCw, Pause, Play } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import { cn, formatDate } from '@/lib/utils';
import toast from 'react-hot-toast';

interface Subscription {
  id: string;
  name: string;
  planName: string | null;
  status: string;
  startDate: string;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  amount: string;
  currency: string | null;
  billingFrequency: string;
  autoRenew: boolean;
  paymentMethod: string | null;
  last4: string | null;
  contactId: string | null;
  companyId: string | null;
  cancelledAt: string | null;
  trialEndDate: string | null;
  createdAt: string;
  updatedAt: string | null;
}

const statusColors: Record<string, string> = {
  active: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  trialing: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  paused: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  cancelled: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  past_due: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400',
};

interface SubscriptionResponse { data: Subscription }

const SUBSCRIPTION_QUERY = (id: string) => ['tenant', 'subscriptions', id] as const;

export default function SubscriptionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const _router = useRouter();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Partial<Subscription>>({});
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);

  // #1328: detail read via TanStack Query.
  const { data, isLoading: loading, error, refetch } = useApiQuery<SubscriptionResponse>(
    SUBSCRIPTION_QUERY(id),
    `/api/tenant/subscriptions/${id}`,
    { enabled: !!id },
  );
  const subscription = data?.data;

  // #2872: a refresh of a read that already succeeded keeps `data`, so the error
  // flag alone conflates an outage with a stale record. pause / resume / cancel and
  // save all end in `invalidate()` on this exact key, so right after the operator
  // pauses a subscription the ordinary state is "kept record + refused revalidation"
  // — and the page fell through to "Subscription not found", claiming the record is
  // gone because the refresh was refused. `failed` is the never-answered outage;
  // `stale` keeps the fields that did load and says they are the last read.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const invalidate = () => queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY(id) });

  const saveMutation = useMutation({
    mutationFn: async (body: Partial<Subscription>) => {
      await fetchJsonOrThrow(`/api/tenant/subscriptions/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => {
      setEditing(false);
      toast.success('Subscription updated');
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to update subscription'),
  });

  const statusActionMutation = useMutation({
    mutationFn: async ({ newStatus }: { action: 'pause' | 'resume'; newStatus: string }) => {
      await fetchJsonOrThrow(`/api/tenant/subscriptions/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
    },
    onSuccess: (_data, variables) => {
      toast.success(`Subscription ${variables.action}d`);
      invalidate();
    },
    onError: (e, variables) => toast.error(e instanceof Error && e.message ? e.message : `Failed to ${variables.action} subscription`),
  });

  const cancelMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { status: 'cancelled' };
      body['cancelledAt'] = new Date().toISOString();
      await fetchJsonOrThrow(`/api/tenant/subscriptions/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => {
      toast.success('Subscription cancelled');
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to cancel subscription'),
  });

  const handleEdit = () => {
    if (subscription) {
      setForm({
        name: subscription.name,
        planName: subscription.planName,
        amount: subscription.amount,
        billingFrequency: subscription.billingFrequency,
        autoRenew: subscription.autoRenew,
        currentPeriodEnd: subscription.currentPeriodEnd,
      });
      setEditing(true);
    }
  };

  const handleSave = () => saveMutation.mutate(form);

  const handleStatusAction = (action: 'pause' | 'resume' | 'cancel') => {
    const statusMap = { pause: 'paused', resume: 'active', cancel: 'cancelled' };
    if (action === 'cancel') {
      setShowCancelConfirm(true);
      return;
    }
    statusActionMutation.mutate({ action, newStatus: statusMap[action] });
  };

  const handleCancelSubscription = async () => {
    cancelMutation.mutate();
  };

  if (loading) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-6 w-32 bg-muted rounded" />
        <div className="h-8 w-64 max-w-full bg-muted rounded" />
        <div className="admin-card p-6 space-y-4">
          {[...Array(5)].map((_, i) => <div key={i} className="h-4 w-full bg-muted rounded" />)}
        </div>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="space-y-4 animate-fade-in">
        <Link href="/tenant/subscriptions" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors">
          <ArrowLeft className="w-4 h-4" /> Back to Subscriptions
        </Link>
        <InlineErrorState message={`Failed to load subscription: ${reason}`} onRetry={refetch} />
      </div>
    );
  }

  if (!subscription) {
    return (
      <div className="space-y-4">
        {stale && (
          <InlineErrorState
            message={`Could not refresh, so this page is the last read: ${reason}. A subscription you just created or restored may not be reflected here.`}
            onRetry={refetch}
          />
        )}
        <div className="text-center py-12">
          <CreditCard className="w-12 h-12 mx-auto mb-3 text-muted-foreground/30" />
          <p className="text-lg font-semibold">Subscription not found</p>
          <Link href="/tenant/subscriptions" className="text-sm text-violet-600 hover:underline mt-2 inline-block">Back to subscriptions</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the subscription below is the last read: ${reason}. A pause, resume or cancellation you just made may not be reflected here.`}
          onRetry={refetch}
        />
      )}
      <ConfirmDialog
        open={showCancelConfirm}
        onOpenChange={setShowCancelConfirm}
        title="Cancel Subscription?"
        message="Your subscription will be canceled at the end of the current billing period. Your data will be retained for 30 days. You can reactivate within 30 days to restore access."
        confirmLabel="Cancel Subscription"
        variant="danger"
        onConfirm={handleCancelSubscription}
      />
      {/* Back button */}
      <Link href="/tenant/subscriptions" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors">
        <ArrowLeft className="w-4 h-4" /> Back to Subscriptions
      </Link>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-lg sm:text-xl font-bold">{subscription.name}</h1>
            <span className={cn('px-2 py-1 text-xs rounded-full font-medium', statusColors[subscription.status])}>{subscription.status}</span>
          </div>
          {subscription.planName && <p className="text-sm text-muted-foreground mt-1">{subscription.planName}</p>}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={handleEdit} className="flex items-center gap-1.5 px-3 py-2 text-sm border border-border rounded-lg hover:bg-accent transition-colors">
            <Edit2 className="w-3.5 h-3.5" /> Edit
          </button>

        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap gap-2">
        {subscription.status === 'active' && (
          <button onClick={() => handleStatusAction('pause')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded-lg hover:bg-accent transition-colors">
            <Pause className="w-3 h-3" /> Pause
          </button>
        )}
        {subscription.status === 'paused' && (
          <button onClick={() => handleStatusAction('resume')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded-lg hover:bg-accent transition-colors">
            <Play className="w-3 h-3" /> Resume
          </button>
        )}
        {subscription.status !== 'cancelled' && (
          <button onClick={() => handleStatusAction('cancel')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-red-200 text-red-600 rounded-lg hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-900/20 transition-colors">
            <X className="w-3 h-3" /> Cancel Subscription
          </button>
        )}
      </div>

      {/* Details */}
      {editing ? (
        <div className="admin-card p-4 sm:p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="sub-name" className="block text-sm font-medium mb-1">Name</label>
              <input id="sub-name" type="text" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="sub-plan-name" className="block text-sm font-medium mb-1">Plan Name</label>
              <input id="sub-plan-name" type="text" value={form.planName || ''} onChange={(e) => setForm({ ...form, planName: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="sub-amount" className="block text-sm font-medium mb-1">Amount</label>
              <input id="sub-amount" type="number" step="0.01" value={form.amount || ''} onChange={(e) => setForm({ ...form, amount: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="sub-billing-frequency" className="block text-sm font-medium mb-1">Billing Frequency</label>
              <select id="sub-billing-frequency" value={form.billingFrequency || ''} onChange={(e) => setForm({ ...form, billingFrequency: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm">
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </select>
            </div>
            <div>
              <label htmlFor="sub-period-end" className="block text-sm font-medium mb-1">Period End</label>
              <input id="sub-period-end" type="date" value={form.currentPeriodEnd || ''} onChange={(e) => setForm({ ...form, currentPeriodEnd: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div className="flex items-center gap-2 pt-6">
              <input id="sub-auto-renew" type="checkbox" checked={form.autoRenew ?? false} onChange={(e) => setForm({ ...form, autoRenew: e.target.checked })} className="w-4 h-4" />
              <label htmlFor="sub-auto-renew" className="text-sm">Auto-renew</label>
            </div>
          </div>
          <div className="flex gap-2 pt-2">
            <button onClick={() => setEditing(false)} className="flex items-center gap-1.5 px-4 py-2 border border-border rounded-lg text-sm hover:bg-accent">
              <X className="w-3.5 h-3.5" /> Cancel
            </button>
            <button onClick={handleSave} className="flex items-center gap-1.5 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-semibold hover:bg-violet-700">
              <Save className="w-3.5 h-3.5" /> Save Changes
            </button>
          </div>
        </div>
      ) : (
        <div className="admin-card p-4 sm:p-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><DollarSign className="w-3 h-3" /> Amount</p>
              <p className="text-xl font-bold text-violet-600">${parseFloat(subscription.amount).toFixed(2)}<span className="text-xs text-muted-foreground font-normal">/{subscription.billingFrequency}</span></p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><Calendar className="w-3 h-3" /> Start Date</p>
              <p className="text-sm font-medium">{formatDate(subscription.startDate)}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><Calendar className="w-3 h-3" /> Period End</p>
              <p className="text-sm font-medium">{subscription.currentPeriodEnd ? formatDate(subscription.currentPeriodEnd) : '-'}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-1">Currency</p>
              <p className="text-sm font-medium">{subscription.currency || 'USD'}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><RefreshCw className="w-3 h-3" /> Auto-renew</p>
              <p className="text-sm font-medium">{subscription.autoRenew ? 'Yes' : 'No'}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-1">Created</p>
              <p className="text-sm font-medium">{formatDate(subscription.createdAt)}</p>
            </div>
            {subscription.trialEndDate && (
              <div>
                <p className="text-xs text-muted-foreground mb-1">Trial Ends</p>
                <p className="text-sm font-medium">{formatDate(subscription.trialEndDate)}</p>
              </div>
            )}
            {subscription.cancelledAt && (
              <div>
                <p className="text-xs text-muted-foreground mb-1">Cancelled At</p>
                <p className="text-sm font-medium text-red-600">{formatDate(subscription.cancelledAt)}</p>
              </div>
            )}
          </div>

          {subscription.contactId && (
            <div className="mt-4 pt-4 border-t border-border">
              <p className="text-xs text-muted-foreground mb-1">Contact</p>
              <Link href={`/tenant/contacts/${subscription.contactId}`} className="text-sm text-violet-600 hover:underline">
                View Contact
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
