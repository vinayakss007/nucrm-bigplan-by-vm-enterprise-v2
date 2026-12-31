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
import Link from 'next/link';
import { ArrowLeft, Edit2, Trash2, Save, X, FileText, Send, CheckCircle, XCircle, Calendar, ShoppingCart, Download, Mail, Receipt } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { PromptDialog } from '@/components/ui/prompt-dialog';
import { cn, formatDate } from '@/lib/utils';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow, fetchJsonSafe } from '@/lib/fetch-json';
import { formatMoney } from '@/lib/currency';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

interface Quote {
  id: string;
  title: string;
  quoteNumber: string | null;
  status: string;
  subtotal: string | null;
  discount: string | null;
  tax: string | null;
  totalAmount: string;
  expiresAt: string | null;
  notes: string | null;
  terms: string | null;
  contactId: string | null;
  dealId: string | null;
  sentAt: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  createdAt: string;
  updatedAt: string | null;
}

const statusColors: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  sent: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  viewed: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400',
  accepted: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  declined: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  expired: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  cancelled: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400',
};

interface QuoteResponse { data: Quote; /** The quote's currency (metadata, else workspace), sent by GET /api/tenant/quotes/[id]. */ currency?: string }

const QUOTE_QUERY = (id: string) => ['tenant', 'quotes', id] as const;

export default function QuoteDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Partial<Quote>>({});
  const [showEmailDialog, setShowEmailDialog] = useState(false);

  // #1328: detail read via TanStack Query. Terms, notes and every money field are fields of
  // this one response, so a refused refresh stales the whole document — there is no second
  // read on the page to retry by accident.
  const { data, isLoading: loading, error, refetch } = useApiQuery<QuoteResponse>(
    QUOTE_QUERY(id),
    `/api/tenant/quotes/${id}`,
    { enabled: !!id },
  );
  const quote = data?.data;
  // The quote's own currency, else the workspace's (was a literal `$`).
  const workspaceCurrency = useWorkspaceCurrency();
  const money = (v: string | number | null | undefined) => formatMoney(v ?? 0, data?.currency ?? workspaceCurrency);

  // #2872: four of this page's own writes — saving the edit form, Send Quote / Accept /
  // Decline, and the Send-via-Email dialog's onConfirm — end in `invalidate()`, which targets
  // QUOTE_QUERY(id), this exact key. So the state right after a quote is marked sent is the
  // quote still on screen plus a set flag, and the page keyed only off that flag: it toasted,
  // faded, and fell into `if (!quote)` to report the quote as not found. A 404 is a different
  // answer — quotes/[id] 404s only when no live row matches this id and tenant (a refusal is
  // a 403) — so "does not exist" must stay out of the outage branch.
  const failed = Boolean(error) && !data;
  const notFound = failed && error?.status === 404;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const invalidate = () => queryClient.invalidateQueries({ queryKey: QUOTE_QUERY(id) });

  const saveMutation = useMutation({
    mutationFn: async (body: Partial<Quote>) => {
      await fetchJsonOrThrow(`/api/tenant/quotes/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => {
      setEditing(false);
      toast.success('Quote updated');
      invalidate();
    },
    onError: () => toast.error('Failed to update quote'),
  });

  const statusMutation = useMutation({
    mutationFn: async (newStatus: string) => {
      // #3408: a refused status change can no longer update the local badge.
      await fetchJsonOrThrow(`/api/tenant/quotes/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      return newStatus;
    },
    onSuccess: (newStatus) => {
      toast.success(`Quote marked as ${newStatus}`);
      invalidate();
    },
    onError: () => toast.error('Failed to change status'),
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow(`/api/tenant/quotes/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => {
      toast.success('Quote deleted');
      router.push('/tenant/quotes');
    },
    onError: () => toast.error('Failed to delete quote'),
  });

  const handleEdit = () => {
    if (quote) {
      setForm({
        title: quote.title,
        subtotal: quote.subtotal,
        discount: quote.discount,
        tax: quote.tax,
        totalAmount: quote.totalAmount,
        expiresAt: quote.expiresAt,
        notes: quote.notes,
        terms: quote.terms,
      });
      setEditing(true);
    }
  };

  const handleSave = () => {
    const body: Partial<Quote> = { ...form };
    // A cleared date input is '', not a timestamp: clearing means null. And the
    // route's numeric validation rejects null money fields, so echoing an
    // untouched null back (subtotal/discount/tax/totalAmount are nullable
    // columns) turned "edit the title" into a 400.
    if (!body.expiresAt) body.expiresAt = null;
    for (const field of ['subtotal', 'discount', 'tax', 'totalAmount'] as const) {
      if (body[field] == null) delete body[field];
    }
    saveMutation.mutate(body);
  };

  const handleStatusChange = (newStatus: string) => statusMutation.mutate(newStatus);

  const handleDelete = async () => {
    await confirmThen('Are you sure you want to delete this quote?', async () => {
      deleteMutation.mutate();
    });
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

  // The read never answered, and the server was not asked whether this quote exists. None of
  // the write controls below may be offered against an id this session only failed to read.
  if (failed && !notFound) {
    return (
      <div className="space-y-4 animate-fade-in">
        <Link href="/tenant/quotes" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors">
          <ArrowLeft className="w-4 h-4" /> Back to Quotes
        </Link>
        <InlineErrorState message={`Failed to load quote: ${reason}`} onRetry={() => void refetch()} />
      </div>
    );
  }

  // The read answered and there is no quote in it — the 404 above, or a 2xx with an empty
  // body. It says so plainly, and a refused refresh on top of it still carries the caveat
  // rather than silently claiming the quote is gone.
  if (!quote) {
    return (
      <div className="space-y-4 animate-fade-in">
        {stale && (
          <InlineErrorState
            message={`Could not refresh, so this page is the last read: ${reason}. The quote may have been deleted since it last answered — that is not the same as never loading.`}
            onRetry={() => void refetch()}
          />
        )}
        <div className="text-center py-12">
          <FileText className="w-12 h-12 mx-auto mb-3 text-muted-foreground/30" />
          <p className="text-lg font-semibold">Quote not found</p>
          <Link href="/tenant/quotes" className="text-sm text-violet-600 hover:underline mt-2 inline-block">Back to quotes</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      {/* Back button */}
      <Link href="/tenant/quotes" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors">
        <ArrowLeft className="w-4 h-4" /> Back to Quotes
      </Link>

      {/* Kept document, refused refresh: the quote stays on screen and says what it may not show. */}
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so this quote is the last read: ${reason}. The status you just sent or accepted, the edit you just saved, or the email you just sent may not be reflected here.`}
          onRetry={() => void refetch()}
        />
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-lg sm:text-xl font-bold">{quote.title}</h1>
            <span className={cn('px-2 py-1 text-xs rounded-full font-medium', statusColors[quote.status])}>{quote.status}</span>
          </div>
          {quote.quoteNumber && <p className="text-sm text-muted-foreground mt-1">#{quote.quoteNumber}</p>}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={handleEdit} className="flex items-center gap-1.5 px-3 py-2 text-sm border border-border rounded-lg hover:bg-accent transition-colors">
            <Edit2 className="w-3.5 h-3.5" /> Edit
          </button>
          <button onClick={handleDelete} className="flex items-center gap-1.5 px-3 py-2 text-sm border border-red-200 text-red-600 rounded-lg hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-900/20 transition-colors">
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => window.open(`/api/tenant/quotes/${id}/pdf`, '_blank')}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded-lg hover:bg-accent transition-colors"
        >
          <Download className="w-3 h-3" /> Download PDF
        </button>
        <button
          onClick={() => setShowEmailDialog(true)}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded-lg hover:bg-accent transition-colors"
        >
          <Mail className="w-3 h-3" /> Send via Email
        </button>
        {quote.status === 'draft' && (
          <button onClick={() => handleStatusChange('sent')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors">
            <Send className="w-3 h-3" /> Send Quote
          </button>
        )}
        {/* #3407: accepted/declined are transitions from sent/viewed, not from
            draft — the API now refuses draft→accepted and draft→declined, so the
            controls must not offer them. Send Quote is the draft's next step. */}
        {['sent', 'viewed'].includes(quote.status) && (
          <>
            <button onClick={() => handleStatusChange('accepted')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors">
              <CheckCircle className="w-3 h-3" /> Accept
            </button>
            <button onClick={() => handleStatusChange('declined')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-red-200 text-red-600 rounded-lg hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-900/20 transition-colors">
              <XCircle className="w-3 h-3" /> Decline
            </button>
          </>
        )}
        {quote.status === 'accepted' && (
          <>
            <Link href={`/tenant/orders?fromQuote=${quote.id}`} className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-violet-600 text-white rounded-lg hover:bg-violet-700 transition-colors">
              <ShoppingCart className="w-3 h-3" /> Convert to Order
            </Link>
            <button
              onClick={() => confirmThen('Convert this quote to an invoice?', async () => {
                // #3408: a refused conversion never navigates as if it landed. An already
                // converted quote opens its invoice (flow review: the id was dropped).
                const res = await fetchJsonSafe<{ invoiceNumber: string; invoiceId: string }>(`/api/tenant/quotes/${id}/convert-to-invoice`, { method: 'POST' });
                const existing = res.status === 'error' && res.code === 'ALREADY_CONVERTED' ? (res.details as { invoiceId?: string } | undefined)?.invoiceId : undefined;
                if (res.status === 'ok') { toast.success(`Invoice ${res.data.invoiceNumber} created`); router.push(`/tenant/invoices/${res.data.invoiceId}`); }
                else if (existing) { toast('This quote is already invoiced'); router.push(`/tenant/invoices/${existing}`); }
                else toast.error(res.status === 'error' ? res.message : 'Failed to convert quote');
              }, 'always', 'Convert')}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors"
            >
              <Receipt className="w-3 h-3" /> Convert to Invoice
            </button>
          </>
        )}
      </div>

      {/* Details */}
      {editing ? (
        <div className="admin-card p-4 sm:p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="qt-title" className="block text-sm font-medium mb-1">Title</label>
              <input id="qt-title" type="text" value={form.title || ''} onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="qt-expires-at" className="block text-sm font-medium mb-1">Expires At</label>
              <input id="qt-expires-at" type="date" value={form.expiresAt ? form.expiresAt.split('T')[0] : ''} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="qt-subtotal" className="block text-sm font-medium mb-1">Subtotal</label>
              <input id="qt-subtotal" type="number" step="0.01" value={form.subtotal || ''} onChange={(e) => setForm({ ...form, subtotal: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="qt-discount" className="block text-sm font-medium mb-1">Discount</label>
              <input id="qt-discount" type="number" step="0.01" value={form.discount || ''} onChange={(e) => setForm({ ...form, discount: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="qt-tax" className="block text-sm font-medium mb-1">Tax</label>
              <input id="qt-tax" type="number" step="0.01" value={form.tax || ''} onChange={(e) => setForm({ ...form, tax: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="qt-total-amount" className="block text-sm font-medium mb-1">Total Amount</label>
              <input id="qt-total-amount" type="number" step="0.01" value={form.totalAmount || ''} onChange={(e) => setForm({ ...form, totalAmount: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
          </div>
          <div>
            <label htmlFor="qt-terms" className="block text-sm font-medium mb-1">Terms</label>
            <textarea id="qt-terms" value={form.terms || ''} onChange={(e) => setForm({ ...form, terms: e.target.value })} rows={4}
              className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
          </div>
          <div>
            <label htmlFor="qt-notes" className="block text-sm font-medium mb-1">Notes</label>
            <textarea id="qt-notes" value={form.notes || ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={3}
              className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
          </div>
          <div className="flex gap-2 pt-2">
            <button onClick={() => setEditing(false)} className="flex items-center gap-1.5 px-4 py-2 border border-border rounded-lg text-sm hover:bg-accent">
              <X className="w-3.5 h-3.5" /> Cancel
            </button>
            <button onClick={handleSave} disabled={saveMutation.isPending} className="flex items-center gap-1.5 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-semibold hover:bg-violet-700 disabled:opacity-60 disabled:cursor-not-allowed">
              <Save className="w-3.5 h-3.5" /> {saveMutation.isPending ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Quote Summary */}
          <div className="admin-card p-4 sm:p-6">
            <h2 className="text-sm font-semibold mb-3">Quote Details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><Calendar className="w-3 h-3" /> Created</p>
                <p className="text-sm font-medium">{formatDate(quote.createdAt)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><Calendar className="w-3 h-3" /> Valid Until</p>
                <p className="text-sm font-medium">{quote.expiresAt ? formatDate(quote.expiresAt) : '-'}</p>
              </div>
              {quote.sentAt && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Sent At</p>
                  <p className="text-sm font-medium">{formatDate(quote.sentAt)}</p>
                </div>
              )}
              {quote.acceptedAt && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Accepted At</p>
                  <p className="text-sm font-medium text-green-600">{formatDate(quote.acceptedAt)}</p>
                </div>
              )}
              {quote.declinedAt && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Declined At</p>
                  <p className="text-sm font-medium text-red-600">{formatDate(quote.declinedAt)}</p>
                </div>
              )}
            </div>

            {/* Totals */}
            <div className="mt-4 pt-4 border-t border-border">
              <div className="space-y-2 max-w-xs ml-auto">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span>{money(quote.subtotal || '0')}</span>
                </div>
                {quote.discount && parseFloat(quote.discount) > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Discount</span>
                    <span className="text-red-600">-{money(quote.discount)}</span>
                  </div>
                )}
                {quote.tax && parseFloat(quote.tax) > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Tax</span>
                    <span>{money(quote.tax)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm font-bold border-t border-border pt-2">
                  <span>Total</span>
                  <span className="text-violet-600">{money(quote.totalAmount)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Contact/Deal */}
          {(quote.contactId || quote.dealId) && (
            <div className="admin-card p-4 sm:p-6">
              <div className="flex gap-6">
                {quote.contactId && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">Contact</p>
                    <Link href={`/tenant/contacts/${quote.contactId}`} className="text-sm text-violet-600 hover:underline">
                      View Contact
                    </Link>
                  </div>
                )}
                {quote.dealId && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">Deal</p>
                    <Link href={`/tenant/deals/${quote.dealId}`} className="text-sm text-violet-600 hover:underline">
                      View Deal
                    </Link>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Terms */}
          {quote.terms && (
            <div className="admin-card p-4 sm:p-6">
              <h2 className="text-sm font-semibold mb-2">Terms</h2>
              <p className="text-sm whitespace-pre-wrap">{quote.terms}</p>
            </div>
          )}

          {/* Notes */}
          {quote.notes && (
            <div className="admin-card p-4 sm:p-6">
              <h2 className="text-sm font-semibold mb-2">Notes</h2>
              <p className="text-sm whitespace-pre-wrap">{quote.notes}</p>
            </div>
          )}
        </>
      )}

      {/* Send via Email dialog (#1114) */}
      <PromptDialog
        open={showEmailDialog}
        onOpenChange={setShowEmailDialog}
        title="Send Quote via Email"
        message="Enter the email address to send this quote to."
        placeholder="name@company.com"
        confirmLabel="Send"
        validate={(v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)}
        invalidMessage="Please enter a valid email address"
        onConfirm={async (email) => {
          try {
            // #3408: a refused send can no longer flash a success toast.
            await fetchJsonOrThrow(`/api/tenant/offers/${id}/send`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              // The route reads `to_email`; `email` was silently ignored, so the
              // address the operator typed never reached the sender.
              body: JSON.stringify({ to_email: email }),
            });
            toast.success(`Quote sent to ${email}`);
            invalidate();
          } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to send email');
          }
        }}
      />
    </div>
  );
}
