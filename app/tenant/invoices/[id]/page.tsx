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
import { ArrowLeft, Edit2, Trash2, Save, X, FileText, Send, CheckCircle, XCircle, Calendar, Download, Mail, DollarSign, AlertTriangle } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { PromptDialog } from '@/components/ui/prompt-dialog';
import { cn, formatDate } from '@/lib/utils';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { RecurringPanel } from '@/components/tenant/invoices/recurring-panel';
import { formatMoney } from '@/lib/currency';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

interface Invoice {
  id: string;
  title: string | null;
  invoiceNumber: string;
  status: string;
  issueDate: string;
  dueDate: string | null;
  subtotal: string | null;
  discountType: string | null;
  discountValue: string | null;
  discountAmount: string | null;
  taxRate: string | null;
  taxAmount: string | null;
  totalAmount: string;
  amountPaid: string | null;
  balanceDue: string | null;
  currency: string | null;
  notes: string | null;
  terms: string | null;
  footer: string | null;
  contactId: string | null;
  companyId: string | null;
  quoteId: string | null;
  orderId: string | null;
  paymentMethod: string | null;
  paymentReference: string | null;
  sentAt: string | null;
  paidAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string | null;
}

const statusColors: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  sent: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  viewed: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400',
  paid: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  overdue: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  cancelled: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400',
  partial: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
};

interface InvoiceResponse { data: Invoice }

const INVOICE_QUERY = (id: string) => ['tenant', 'invoices', id] as const;

export default function InvoiceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Partial<Invoice>>({});
  const [showEmailDialog, setShowEmailDialog] = useState(false);

  // #1328: detail read via TanStack Query.
  const { data, isLoading: loading, error, refetch } = useApiQuery<InvoiceResponse>(
    INVOICE_QUERY(id),
    `/api/tenant/invoices/${id}`,
    { enabled: !!id },
  );
  const invoice = data?.data;
  const workspaceCurrency = useWorkspaceCurrency();
  // A refused read is not "this invoice does not exist": 404 is the only
  // answer that means that (the route scopes by tenant and 404s on no match).
  const failed = Boolean(error) && !data;
  const notFound = failed && error?.status === 404;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const invalidate = () => queryClient.invalidateQueries({ queryKey: INVOICE_QUERY(id) });
  const saveMutation = useMutation({
    mutationFn: async (body: Partial<Invoice>) => {
      // #3408: a refused update reaches onError with the server's reason.
      await fetchJsonOrThrow(`/api/tenant/invoices/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => {
      setEditing(false);
      toast.success('Invoice updated');
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to update invoice'),
  });

  const statusMutation = useMutation({
    mutationFn: async (newStatus: string) => {
      // #2226: 'paid' is derived from the payment ledger — record a payment for
      // the outstanding balance instead of hand-setting the status via PUT.
      if (newStatus === 'paid') {
        const outstanding = Math.max(
          0,
          parseFloat(invoice?.balanceDue ?? '') || parseFloat(invoice?.totalAmount ?? '') || 0,
        );
        if (outstanding <= 0) throw new Error('Nothing outstanding — this invoice is already settled');
        // #3408: a refused payment cannot mark the invoice paid locally.
        await fetchJsonOrThrow(`/api/tenant/invoices/${id}/payments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ amount: outstanding, payment_date: new Date().toISOString().slice(0, 10) }),
        });
        return newStatus;
      }
      // #3408: a refused status change cannot toast success.
      await fetchJsonOrThrow(`/api/tenant/invoices/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      return newStatus;
    },
    onSuccess: (newStatus) => {
      toast.success(`Invoice marked as ${newStatus}`);
      invalidate();
    },
    onError: (err: Error) => toast.error(err.message || 'Failed to change status'),
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      // #3408: a refused delete can no longer navigate as if it landed.
      await fetchJsonOrThrow(`/api/tenant/invoices/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => {
      toast.success('Invoice deleted');
      router.push('/tenant/invoices');
    },
    onError: () => toast.error('Failed to delete invoice'),
  });

  const handleEdit = () => {
    if (invoice) {
      setForm({
        title: invoice.title,
        issueDate: invoice.issueDate,
        dueDate: invoice.dueDate,
        subtotal: invoice.subtotal,
        discountType: invoice.discountType,
        discountValue: invoice.discountValue,
        discountAmount: invoice.discountAmount,
        taxRate: invoice.taxRate,
        taxAmount: invoice.taxAmount,
        totalAmount: invoice.totalAmount,
        notes: invoice.notes,
        terms: invoice.terms,
        footer: invoice.footer,
        paymentMethod: invoice.paymentMethod,
        paymentReference: invoice.paymentReference,
      });
      setEditing(true);
    }
  };

  const handleSave = () => saveMutation.mutate(form);

  const handleStatusChange = (newStatus: string) => statusMutation.mutate(newStatus);

  const handleDelete = async () => {
    await confirmThen('Are you sure you want to delete this invoice?', async () => {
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

  if (failed && !notFound) {
    return (
      <div className="text-center py-12">
        <AlertTriangle className="w-12 h-12 mx-auto mb-3 text-amber-500/60" />
        <p className="text-lg font-semibold">Invoice could not be loaded</p>
        <p className="text-sm text-muted-foreground mt-1">{reason}</p>
        <div className="flex items-center justify-center gap-3 mt-4">
          <button onClick={() => refetch()} className="text-sm px-3 py-2 rounded-lg border border-border hover:bg-accent">Try again</button>
          <Link href="/tenant/invoices" className="text-sm text-violet-600 hover:underline">Back to invoices</Link>
        </div>
      </div>
    );
  }

  if (!invoice) {
    return (
      <div className="text-center py-12">
        <FileText className="w-12 h-12 mx-auto mb-3 text-muted-foreground/30" />
        <p className="text-lg font-semibold">Invoice not found</p>
        <Link href="/tenant/invoices" className="text-sm text-violet-600 hover:underline mt-2 inline-block">Back to invoices</Link>
      </div>
    );
  }

  const fmt = (v: string | null | undefined) => formatMoney(v ?? 0, invoice?.currency ?? workspaceCurrency);

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      {stale && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-800 dark:bg-amber-950/20 dark:text-amber-300">
          Could not refresh this invoice ({reason}) — showing the last read.
        </div>
      )}
      {/* Back button */}
      <Link href="/tenant/invoices" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors">
        <ArrowLeft className="w-4 h-4" /> Back to Invoices
      </Link>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-lg sm:text-xl font-bold">{invoice.title || invoice.invoiceNumber}</h1>
            <span className={cn('px-2 py-1 text-xs rounded-full font-medium', statusColors[invoice.status])}>{invoice.status}</span>
          </div>
          {invoice.invoiceNumber && <p className="text-sm text-muted-foreground mt-1">#{invoice.invoiceNumber}</p>}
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
          onClick={() => window.open(`/api/tenant/invoices/${id}/pdf`, '_blank')}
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
        {invoice.status === 'draft' && (
          <button onClick={() => handleStatusChange('sent')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors">
            <Send className="w-3 h-3" /> Send Invoice
          </button>
        )}
        {['draft', 'sent', 'viewed', 'overdue'].includes(invoice.status) && (
          <button onClick={() => handleStatusChange('paid')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors">
            <CheckCircle className="w-3 h-3" /> Mark Paid
          </button>
        )}
        {['sent', 'viewed'].includes(invoice.status) && (
          <button onClick={() => handleStatusChange('overdue')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-red-200 text-red-600 rounded-lg hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-900/20 transition-colors">
            <XCircle className="w-3 h-3" /> Mark Overdue
          </button>
        )}
        {invoice.quoteId && (
          <Link href={`/tenant/quotes/${invoice.quoteId}`} className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded-lg hover:bg-accent transition-colors">
            <FileText className="w-3 h-3" /> View Quote
          </Link>
        )}
      </div>

      {/* Details */}
      {editing ? (
        <div className="admin-card p-4 sm:p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="inv-title" className="block text-sm font-medium mb-1">Title</label>
              <input id="inv-title" type="text" value={form.title || ''} onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="inv-issue-date" className="block text-sm font-medium mb-1">Issue Date</label>
              <input id="inv-issue-date" type="date" value={form.issueDate || ''} onChange={(e) => setForm({ ...form, issueDate: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="inv-due-date" className="block text-sm font-medium mb-1">Due Date</label>
              <input id="inv-due-date" type="date" value={form.dueDate || ''} onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="inv-subtotal" className="block text-sm font-medium mb-1">Subtotal</label>
              <input id="inv-subtotal" type="number" min="0" step="0.01" value={form.subtotal || ''} onChange={(e) => setForm({ ...form, subtotal: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="inv-discount-amount" className="block text-sm font-medium mb-1">Discount Amount</label>
              <input id="inv-discount-amount" type="number" min="0" step="0.01" value={form.discountAmount || ''} onChange={(e) => setForm({ ...form, discountAmount: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="inv-tax-amount" className="block text-sm font-medium mb-1">Tax Amount</label>
              <input id="inv-tax-amount" type="number" min="0" step="0.01" value={form.taxAmount || ''} onChange={(e) => setForm({ ...form, taxAmount: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="inv-total-amount" className="block text-sm font-medium mb-1">Total Amount</label>
              <input id="inv-total-amount" type="number" min="0" step="0.01" value={form.totalAmount || ''} onChange={(e) => setForm({ ...form, totalAmount: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            {/* #2226: amountPaid/balanceDue are derived from the payment ledger
                and rejected by the API — record payments instead of editing them. */}
            <div>
              <label htmlFor="inv-payment-method" className="block text-sm font-medium mb-1">Payment Method</label>
              <input id="inv-payment-method" type="text" value={form.paymentMethod || ''} onChange={(e) => setForm({ ...form, paymentMethod: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
            <div>
              <label htmlFor="inv-payment-reference" className="block text-sm font-medium mb-1">Payment Reference</label>
              <input id="inv-payment-reference" type="text" value={form.paymentReference || ''} onChange={(e) => setForm({ ...form, paymentReference: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
            </div>
          </div>
          <div>
            <label htmlFor="inv-terms" className="block text-sm font-medium mb-1">Terms</label>
            <textarea id="inv-terms" value={form.terms || ''} onChange={(e) => setForm({ ...form, terms: e.target.value })} rows={4}
              className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
          </div>
          <div>
            <label htmlFor="inv-notes" className="block text-sm font-medium mb-1">Notes</label>
            <textarea id="inv-notes" value={form.notes || ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={3}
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
          {/* Invoice Summary */}
          <div className="admin-card p-4 sm:p-6">
            <h2 className="text-sm font-semibold mb-3">Invoice Details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><Calendar className="w-3 h-3" /> Issue Date</p>
                <p className="text-sm font-medium">{formatDate(invoice.issueDate)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><Calendar className="w-3 h-3" /> Due Date</p>
                <p className="text-sm font-medium">{invoice.dueDate ? formatDate(invoice.dueDate) : '-'}</p>
              </div>
              {invoice.sentAt && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Sent At</p>
                  <p className="text-sm font-medium">{formatDate(invoice.sentAt)}</p>
                </div>
              )}
              {invoice.paidAt && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><CheckCircle className="w-3 h-3 text-green-600" /> Paid At</p>
                  <p className="text-sm font-medium text-green-600">{formatDate(invoice.paidAt)}</p>
                </div>
              )}
              {invoice.cancelledAt && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Cancelled At</p>
                  <p className="text-sm font-medium text-red-600">{formatDate(invoice.cancelledAt)}</p>
                </div>
              )}
              {invoice.paymentMethod && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1"><DollarSign className="w-3 h-3" /> Payment Method</p>
                  <p className="text-sm font-medium">{invoice.paymentMethod}</p>
                </div>
              )}
              {invoice.paymentReference && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Payment Reference</p>
                  <p className="text-sm font-medium">{invoice.paymentReference}</p>
                </div>
              )}
            </div>

            {/* Totals */}
            <div className="mt-4 pt-4 border-t border-border">
              <div className="space-y-2 max-w-xs ml-auto">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span>{fmt(invoice.subtotal)}</span>
                </div>
                {invoice.discountAmount && parseFloat(invoice.discountAmount) > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Discount</span>
                    <span className="text-red-600">-{fmt(invoice.discountAmount)}</span>
                  </div>
                )}
                {invoice.taxAmount && parseFloat(invoice.taxAmount) > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Tax</span>
                    <span>{fmt(invoice.taxAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm font-bold border-t border-border pt-2">
                  <span>Total</span>
                  <span className="text-violet-600">{fmt(invoice.totalAmount)}</span>
                </div>
                {invoice.amountPaid && parseFloat(invoice.amountPaid) > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Paid</span>
                    <span className="text-green-600">-{fmt(invoice.amountPaid)}</span>
                  </div>
                )}
                {invoice.balanceDue && parseFloat(invoice.balanceDue) > 0 && (
                  <div className="flex justify-between text-sm font-semibold">
                    <span className="text-red-600">Balance Due</span>
                    <span className="text-red-600">{fmt(invoice.balanceDue)}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Contact/Company */}
          {(invoice.contactId || invoice.companyId) && (
            <div className="admin-card p-4 sm:p-6">
              <div className="flex gap-6">
                {invoice.contactId && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">Contact</p>
                    <Link href={`/tenant/contacts/${invoice.contactId}`} className="text-sm text-violet-600 hover:underline">
                      View Contact
                    </Link>
                  </div>
                )}
                {invoice.companyId && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">Company</p>
                    <Link href={`/tenant/companies/${invoice.companyId}`} className="text-sm text-violet-600 hover:underline">
                      View Company
                    </Link>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Terms */}
          {invoice.terms && (
            <div className="admin-card p-4 sm:p-6">
              <h2 className="text-sm font-semibold mb-2">Terms</h2>
              <p className="text-sm whitespace-pre-wrap">{invoice.terms}</p>
            </div>
          )}

          <RecurringPanel invoiceId={id} />
          {/* Notes */}
          {invoice.notes && (
            <div className="admin-card p-4 sm:p-6">
              <h2 className="text-sm font-semibold mb-2">Notes</h2>
              <p className="text-sm whitespace-pre-wrap">{invoice.notes}</p>
            </div>
          )}
        </>
      )}

      {/* Send via Email dialog (#1114) */}
      <PromptDialog
        open={showEmailDialog}
        onOpenChange={setShowEmailDialog}
        title="Send Invoice via Email"
        message="Enter the email address to send this invoice to."
        placeholder="name@company.com"
        confirmLabel="Send"
        validate={(v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)}
        invalidMessage="Please enter a valid email address"
        onConfirm={async (email) => {
          try {
            // #3408: a refused send can no longer toast success.
            await fetchJsonOrThrow(`/api/tenant/invoices/${id}/send`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ to_email: email }),
            });
            toast.success(`Invoice sent to ${email}`);
            invalidate();
          } catch {
            toast.error('Failed to send email');
          }
        }}
      />
    </div>
  );
}
