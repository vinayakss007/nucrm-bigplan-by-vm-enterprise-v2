/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { randomUUID } from '@/lib/uuid';
import { PageHeader } from '@/components/shared/page-header';
import { useState, useEffect, useMemo, Suspense } from 'react';
import { contactOptionsFromEnvelope } from '@/lib/contacts/list-options';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { useSearchParams, useRouter } from 'next/navigation';
import { Plus, Search, Eye, Download, FileText, X } from 'lucide-react';
import { EmptyState } from '@/components/shared/empty-state';
import Link from 'next/link';
import { cn, apiFetch, formatDate } from '@/lib/utils';
import toast from 'react-hot-toast';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import { invoicePayload } from '@/lib/billing/create-payloads';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useOpenCreateParam } from '@/hooks/use-open-create-param';
import { formatMoney } from '@/lib/currency';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

interface Contact { id: string; firstName: string; lastName: string; email: string | null; }
interface Invoice {
  id: string;
  invoiceNumber: string;
  title: string | null;
  status: string;
  issueDate: string;
  dueDate: string | null;
  totalAmount: string;
  balanceDue: string;
  currency?: string | null;
  contactId: string | null;
  contact?: { firstName: string | null; lastName: string | null };
}

const statusColors: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  sent: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  viewed: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400',
  partial: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  paid: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  overdue: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  cancelled: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
};

const INVOICES_QUERY = ['tenant', 'invoices'] as const;
const INVOICE_CONTACTS_QUERY = ['tenant', 'contacts', 'for-invoices'] as const;

function InvoicesPageInner() {
  const workspaceCurrency = useWorkspaceCurrency(); // summary amounts in the workspace currency, not a literal $
  const searchParams = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const initialContactId = searchParams.get('contactId') || '';
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [contactFilter, setContactFilter] = useState(initialContactId);
  const [sortBy, setSortBy] = useState('issueDate');
  const [sortOrder, setSortOrder] = useState<'asc'|'desc'>('desc');
  const [page, setPage] = useState(0);
  const [showModal, setShowModal] = useState(false);
  // "+ New → Invoice" in the header links to ?action=create.
  useOpenCreateParam(() => setShowModal(true));
  const pageSize = 25;
  const [form, setForm] = useState({
    title: '',
    contactId: initialContactId,
    issueDate: new Date().toISOString().split('T')[0],
    dueDate: '',
    notes: '',
    items: [{ rowId: randomUUID(), description: '', quantity: '1', unitPrice: '0' }],
    discountType: 'percentage',
    discountValue: '0',
    taxRate: '0',
  });

  // #1328: reads via TanStack Query (were raw fetch + useEffect).
  // Flow review: a contact filter (e.g. the contact page's Invoices link) is asked
  // of the server; filtering the 50 newest in the browser missed older invoices.
  const { data: invoicesData, isLoading: loading, error: invoicesError, refetch: refetchInvoices } = useApiQuery<{ data?: Invoice[] }>(
    contactFilter ? [...INVOICES_QUERY, { contactId: contactFilter }] : INVOICES_QUERY,
    contactFilter ? `/api/tenant/invoices?limit=200&contactId=${encodeURIComponent(contactFilter)}` : '/api/tenant/invoices',
  );
  const invoices: Invoice[] = useMemo(() => invoicesData?.data ?? [], [invoicesData]);
  useEffect(() => { if (invoicesError) toast.error('Failed to load invoices'); }, [invoicesError]);

  // #2872: create invalidates INVOICES_QUERY, so the error that reaches this page is usually a
  // refused *refresh* of rows that are still on screen. The bare flag cannot tell the two apart,
  // and the list branch treated both as an outage — deleting the ledger one second after a save.
  const failed = Boolean(invoicesError) && !invoicesData;
  const stale = Boolean(invoicesError) && Boolean(invoicesData);
  const reason = invoicesError?.message || 'no response from the server';

  const { data: contactsData, error: contactsError, refetch: refetchContacts } = useApiQuery<{ data?: Array<{ id: string; first_name?: string | null; last_name?: string | null; email?: string | null }> }>(
    INVOICE_CONTACTS_QUERY,
    '/api/tenant/contacts',
  );
  const contacts: Contact[] = useMemo(() => contactOptionsFromEnvelope(contactsData), [contactsData]);
  useEffect(() => { if (contactsError) toast.error('Failed to load contacts'); }, [contactsError]);

  // The secondary read guard:panel-error-state cannot see: it feeds getContactName (every row's
  // Contact column falls back to '-') and the Contact filter (which then offers nobody).
  const contactsFailed = Boolean(contactsError) && !contactsData;
  const contactsStale = Boolean(contactsError) && Boolean(contactsData);
  const contactsReason = contactsError?.message || 'no response from the server';

  const createInvoice = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/tenant/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // #2888: the modal keeps camelCase and `createInvoiceSchema` reads snake_case, so
        // stringifying `form` sent a body whose only surviving key was `title` — the one the route
        // reads off `rawBody`. Zod strips the rest rather than rejecting it, and `line_items` then
        // failed its `min(1)`, so this create has 400'd on every install.
        body: JSON.stringify(invoicePayload(form)),
      });
    },
    onSuccess: () => {
      toast.success('Invoice created successfully');
      setShowModal(false);
      setForm({ title: '', contactId: '', issueDate: new Date().toISOString().split('T')[0], dueDate: '', notes: '', items: [{ rowId: randomUUID(), description: '', quantity: '1', unitPrice: '0' }], discountType: 'percentage', discountValue: '0', taxRate: '0' });
      queryClient.invalidateQueries({ queryKey: INVOICES_QUERY });
    },
    onError: (err) => toast.error(err instanceof Error && err.message ? err.message : 'Failed to create invoice'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // #2230 in-flight lock: double-click must not POST twice.
    if (createInvoice.isPending) return;
    createInvoice.mutate();
  };

  const addItem = () => setForm({ ...form, items: [...form.items, { rowId: randomUUID(), description: '', quantity: '1', unitPrice: '0' } as { rowId: string; description: string; quantity: string; unitPrice: string }] });
  const removeItem = (idx: number) => setForm({ ...form, items: form.items.filter((_, i) => i !== idx) });
  const updateItem = (idx: number, field: string, value: string) => {
    const items = [...form.items];
    items[idx] = { ...items[idx], [field]: value } as { rowId: string; description: string; quantity: string; unitPrice: string };
    setForm({ ...form, items });
  };

  const getContactName = (contactId: string | null) => {
    if (!contactId) return '-';
    const c = contacts.find(c => c.id === contactId);
    return c ? `${c.firstName || ''} ${c.lastName || ''}`.trim() || c.email || '-' : '-';
  };

  const filtered = invoices.filter(i =>
    (i.invoiceNumber.toLowerCase().includes(search.toLowerCase()) || getContactName(i.contactId).toLowerCase().includes(search.toLowerCase())) &&
    (!statusFilter || i.status === statusFilter) &&
    (!contactFilter || i.contactId === contactFilter)
  );

  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
      const aVal = sortBy === 'totalAmount' || sortBy === 'balanceDue' ? parseFloat(a[sortBy as keyof Invoice] as string) : (a[sortBy as keyof Invoice] ?? '');
      const bVal = sortBy === 'totalAmount' || sortBy === 'balanceDue' ? parseFloat(b[sortBy as keyof Invoice] as string) : (b[sortBy as keyof Invoice] ?? '');
      if (typeof aVal === 'number' && typeof bVal === 'number') return sortOrder === 'asc' ? aVal - bVal : bVal - aVal;
      return sortOrder === 'asc' ? String(aVal).localeCompare(String(bVal)) : String(bVal).localeCompare(String(aVal));
    });
  }, [filtered, sortBy, sortOrder]);

  useEffect(() => { setPage(0); }, [search, statusFilter, contactFilter]);

  const paginated = sorted.slice(page * pageSize, (page + 1) * pageSize);
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));

  const totalOutstanding = filtered.filter(i => !['paid', 'cancelled'].includes(i.status)).reduce((sum, i) => sum + parseFloat(i.balanceDue), 0);

  const toggleSort = (field: string) => {
    if (sortBy === field) setSortOrder(o => o === 'asc' ? 'desc' : 'asc');
    else { setSortBy(field); setSortOrder('asc'); }
  };

  const SortHeader = ({ field, children }: { field: string; children: React.ReactNode }) => (
    <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider cursor-pointer select-none hover:text-foreground transition-colors" onClick={() => toggleSort(field)}>
      <span className="inline-flex items-center gap-1">{children}{sortBy === field ? (sortOrder === 'asc' ? ' ▲' : ' ▼') : ''}</span>
    </th>
  );

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      <PageHeader icon={FileText} title="Invoices" description="Manage invoices and payments"
        actions={<>
          <button onClick={() => setShowModal(true)} className="flex items-center gap-2 px-3 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700 text-xs sm:text-sm shrink-0">
            <Plus className="w-4 h-4" /> <span className="hidden sm:inline">Create Invoice</span><span className="sm:hidden">New</span>
          </button>
        </>}
      />

      {/* Stats — every number here is computed from the list, so a failed read would report
          this tenant's money as zero (#2829). Unread renders unavailable, not 0.
          #2872: the dash is for an unread list only — a refused refresh still has the rows, and
          printing — above rows we are also counting contradicts the page itself. */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total', value: failed ? '—' : invoices.length, color: '' },
          { label: 'Outstanding', value: failed ? '—' : formatMoney(totalOutstanding, workspaceCurrency), color: 'text-amber-600' },
          { label: 'Paid', value: failed ? '—' : invoices.filter(i => i.status === 'paid').length, color: 'text-green-600' },
          { label: 'Overdue', value: failed ? '—' : invoices.filter(i => i.status === 'overdue').length, color: 'text-red-600' },
        ].map(s => (
          <div key={s.label} className="admin-card p-3">
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className={cn('text-lg sm:text-xl font-bold', s.color)}>{s.value}</p>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input aria-label="Search invoices" type="text" placeholder="Search invoices..." value={search} onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-10 pr-4 py-2 border border-border rounded-lg bg-card text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" />
        </div>
        <div className="flex gap-2">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 border border-border rounded-lg bg-card text-xs sm:text-sm">
            <option value="">All Status</option>
            <option value="draft">Draft</option>
            <option value="sent">Sent</option>
            <option value="viewed">Viewed</option>
            <option value="partial">Partial</option>
            <option value="paid">Paid</option>
            <option value="overdue">Overdue</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <select value={contactFilter} onChange={(e) => setContactFilter(e.target.value)}
            className="px-3 py-2 border border-border rounded-lg bg-card text-xs sm:text-sm max-w-[160px]">
            <option value="">All Contacts</option>
            {contacts.map(c => (
              <option key={c.id} value={c.id}>{c.firstName} {c.lastName}</option>
            ))}
          </select>
        </div>
      </div>

      {contactsFailed ? (
        // #2872: the guard cannot see a secondary read, and this one is invisible in a worse way
        // than a missing list — an unread contacts list looks like invoices with no customer.
        <InlineErrorState
          message={`Failed to load contacts: ${contactsReason} — the Contact column reads “-” and the Contact filter has nobody to offer, which is not the same as these invoices having no contact.`}
          onRetry={refetchContacts}
        />
      ) : contactsStale ? (
        <InlineErrorState
          message={`Could not refresh the contacts, so the Contact column and filter are working from the last read: ${contactsReason}`}
          onRetry={refetchContacts}
        />
      ) : null}

      {/* Table */}
      {stale && (
        <InlineErrorState
          className="mb-1.5"
          message={`Could not refresh the invoices, so the rows below are the last read: ${reason}`}
          onRetry={refetchInvoices}
        />
      )}
      {loading ? (
        <ListSkeleton />
      ) : failed ? (
        <InlineErrorState message={`Failed to load invoices: ${reason}`} onRetry={refetchInvoices} />
      ) : filtered.length === 0 ? (
        // #2872: rows exist but the search or filters hide them, so this is not the "none yet" state.
        invoices.length > 0 ? (
          <EmptyState type="search" title="No invoice matches this search" description={`${invoices.length} ${invoices.length === 1 ? 'invoice is' : 'invoices are'} hidden by your search or filters.`} actionLabel="Clear search" onAction={() => { setSearch(''); setStatusFilter(''); setContactFilter(''); }} />
        ) : (
          <EmptyState icon={FileText} title="No invoices found" description="Create your first invoice to start billing clients." actionLabel="Create invoice" onAction={() => setShowModal(true)} />
        )
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto -mx-4 px-4 sm:-mx-0 sm:px-0">
            <table className="w-full min-w-[700px]">
              <thead className="border-b border-border bg-muted/30">
                <tr>
                  <SortHeader field="invoiceNumber">Invoice #</SortHeader>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Contact</th>
                  <SortHeader field="title"><span className="hidden sm:inline">Title</span></SortHeader>
                  <SortHeader field="issueDate"><span className="hidden md:inline">Date</span></SortHeader>
                  <SortHeader field="totalAmount">Amount</SortHeader>
                  <SortHeader field="status"><span className="hidden sm:inline">Status</span></SortHeader>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {paginated.map((invoice) => (
                  <tr key={invoice.id} className="hover:bg-accent/30 transition-colors">
                    <td className="px-4 py-3 font-mono text-xs">{invoice.invoiceNumber}</td>
                    <td className="px-4 py-3 text-xs">{getContactName(invoice.contactId)}</td>
                    <td className="px-4 py-3 text-xs hidden sm:table-cell">{invoice.title || '-'}</td>
                    <td className="px-4 py-3 text-xs text-muted-foreground hidden md:table-cell">{formatDate(invoice.issueDate)}</td>
                    <td className="px-4 py-3 text-xs font-semibold">{formatMoney(invoice.totalAmount, invoice.currency ?? workspaceCurrency)}</td>
                    <td className="px-4 py-3 hidden sm:table-cell">
                      <span className={`px-2 py-1 text-[11px] rounded-full font-medium ${statusColors[invoice.status] || 'bg-muted text-muted-foreground'}`}>
                        {invoice.status}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex gap-1">
                        <button onClick={() => router.push(`/tenant/invoices/${invoice.id}`)} className="p-1.5 hover:bg-accent rounded transition-colors" title="View" aria-label="View invoice"><Eye className="w-3.5 h-3.5" /></button>
                        <button onClick={async () => { try { const r = await apiFetch(`/api/tenant/invoices/${invoice.id}/pdf`); if (!r.ok) throw new Error(); const blob = await r.blob(); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `invoice-${invoice.invoiceNumber || invoice.id}.pdf`; a.click(); URL.revokeObjectURL(url); } catch { toast.error('Failed to download PDF'); } }} className="p-1.5 hover:bg-accent rounded transition-colors" title="Download" aria-label="Download invoice"><Download className="w-3.5 h-3.5" /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Pagination */}
          {sorted.length > pageSize && (
            <div className="flex items-center justify-between px-4 py-3 border-t border-border bg-muted/10">
              <p className="text-xs text-muted-foreground">
                Showing <span className="font-semibold text-foreground">{page * pageSize + 1}–{Math.min((page + 1) * pageSize, sorted.length)}</span> of <span className="font-semibold text-foreground">{sorted.length}</span> invoices
              </p>
              <div className="flex items-center gap-1.5">
                <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}
                  className="px-2.5 py-1 text-xs rounded-lg border border-border hover:bg-accent disabled:opacity-40 transition-colors">← Prev</button>
                {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
                  const start = Math.max(0, Math.min(page - 2, totalPages - 5));
                  const pg = start + i;
                  return pg < totalPages ? (
                    <button key={pg} onClick={() => setPage(pg)}
                      className={cn('px-2.5 py-1 text-xs rounded-lg border transition-colors', pg === page ? 'bg-violet-600 text-white border-violet-600' : 'border-border hover:bg-accent')}>
                      {pg + 1}
                    </button>
                  ) : null;
                })}
                <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}
                  className="px-2.5 py-1 text-xs rounded-lg border border-border hover:bg-accent disabled:opacity-40 transition-colors">Next →</button>
              </div>
            </div>
          )}
        </div>
      )}

      <Dialog open={showModal} onOpenChange={(open) => { if (!open) setShowModal(false); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-0 gap-0">
            <DialogHeader className="p-4 border-b">
              <DialogTitle className="text-base sm:text-lg">Create Invoice</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSubmit} className="p-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="inv-title" className="block text-sm font-medium mb-1">Title</label>
                  <input id="inv-title" type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
                <div>
                  <label htmlFor="inv-issue-date" className="block text-sm font-medium mb-1">Issue Date *</label>
                  <input id="inv-issue-date" type="date" value={form.issueDate} onChange={(e) => setForm({ ...form, issueDate: e.target.value })} required
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
              </div>
              <div>
                <label htmlFor="inv-contact" className="block text-sm font-medium mb-1">Contact</label>
                {contactsFailed ? (
                  <InlineErrorState message={`Failed to load contacts, so there is nobody to pick from: ${contactsReason}. That is not the same as the tenant having no contacts saved.`} onRetry={refetchContacts} />
                ) : (
                  <>
                    {contactsStale && (
                      <InlineErrorState className="mb-1.5" message={`Could not refresh the contacts, so the names below are the last read: ${contactsReason}`} onRetry={refetchContacts} />
                    )}
                    <select id="inv-contact" value={form.contactId} onChange={(e) => setForm({ ...form, contactId: e.target.value })}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm">
                      <option value="">Select contact...</option>
                      {contacts.map(c => (
                        <option key={c.id} value={c.id}>{c.firstName} {c.lastName} {c.email ? `(${c.email})` : ''}</option>
                      ))}
                    </select>
                    {contacts.length === 0 && (
                      <p className="text-xs text-muted-foreground mt-1">No contacts saved yet. <Link href="/tenant/contacts?action=create" className="text-primary hover:underline">Add your first contact</Link> to link it here.</p>
                    )}
                  </>
                )}
              </div>
              <div>
                <label htmlFor="inv-due-date" className="block text-sm font-medium mb-1">Due Date</label>
                <input id="inv-due-date" type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
              </div>
              
              <div role="group" aria-labelledby="inv-line-items">
                <span className="block text-sm font-medium mb-2" id="inv-line-items">Line Items</span>
                {form.items.map((item, idx) => (
                  <div key={item.rowId ?? idx} className="flex flex-col sm:flex-row gap-2 mb-2">
                    <input type="text" aria-label={`Line item ${idx + 1} description`} placeholder="Description" value={item.description} onChange={(e) => updateItem(idx, 'description', e.target.value)}
                      className="flex-1 px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                    <div className="flex gap-2">
                      <input type="number" aria-label={`Line item ${idx + 1} quantity`} min="0" step="any" placeholder="Qty" value={item.quantity} onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                        className="w-20 px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                      <input type="number" aria-label={`Line item ${idx + 1} price`} min="0" step="any" placeholder="Price" value={item.unitPrice} onChange={(e) => updateItem(idx, 'unitPrice', e.target.value)}
                        className="w-24 px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                      <button type="button" onClick={() => removeItem(idx)} aria-label="Remove line item" className="p-2 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"><X className="w-4 h-4" /></button>
                    </div>
                  </div>
                ))}
                <button type="button" onClick={addItem} className="text-sm text-violet-600 hover:underline">+ Add Item</button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="inv-discount-type" className="block text-sm font-medium mb-1">Discount Type</label>
                  <select id="inv-discount-type" value={form.discountType} onChange={(e) => setForm({ ...form, discountType: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm">
                    <option value="percentage">Percentage</option>
                    <option value="fixed">Fixed</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="inv-discount-value" className="block text-sm font-medium mb-1">Discount Value</label>
                  <input id="inv-discount-value" type="number" min="0" step="any" value={form.discountValue} onChange={(e) => setForm({ ...form, discountValue: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
                <div>
                  <label htmlFor="inv-tax-rate" className="block text-sm font-medium mb-1">Tax Rate (%)</label>
                  <input id="inv-tax-rate" type="number" min="0" step="any" value={form.taxRate} onChange={(e) => setForm({ ...form, taxRate: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
              </div>

              <div>
                <label htmlFor="inv-notes" className="block text-sm font-medium mb-1">Notes</label>
                <textarea id="inv-notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
              </div>

              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} disabled={createInvoice.isPending} className="flex-1 px-4 py-2 border border-border rounded-lg text-sm font-medium hover:bg-accent disabled:opacity-50">Cancel</button>
                <button type="submit" disabled={createInvoice.isPending} className="flex-1 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-semibold hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed">{createInvoice.isPending ? 'Creating…' : 'Create Invoice'}</button>
              </div>
            </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function InvoicesPage() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <InvoicesPageInner />
    </Suspense>
  );
}