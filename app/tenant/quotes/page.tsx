/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { randomUUID } from '@/lib/uuid';
import { useState, useEffect, useMemo, Suspense } from 'react';
import { contactOptionsFromEnvelope } from '@/lib/contacts/list-options';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery, ApiQueryError } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { EmptyState } from '@/components/shared/empty-state';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Plus, Search, FileText, X, Send, Loader2 } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import { formatMoney, quoteCurrencyFromMetadata } from '@/lib/currency';
import { quotePayload } from '@/lib/billing/create-payloads';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { RecordPicker } from '@/components/tenant/record-picker';
import { useOpenCreateParam } from '@/hooks/use-open-create-param';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';
import { useCompanyFilter, CompanyFilterChip } from '@/components/tenant/company-filter';

interface Contact { id: string; firstName: string; lastName: string; email: string | null; }
interface Quote {
  id: string;
  quoteNumber: string | null;
  title: string;
  status: string;
  subtotal: string | null;
  totalAmount: string;
  /** quotes have no currency column; the creation-time workspace currency lives here (#5402). */
  metadata?: unknown;
  contactId: string | null;
  expiresAt: string | null;
  createdAt: string;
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

export default function QuotesPage() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center p-4 sm:p-6 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading...</div>}>
      <QuotesPageInner />
    </Suspense>
  );
}

const QUOTES_QUERY = ['tenant', 'quotes'] as const;
const QUOTE_CONTACTS_QUERY = ['tenant', 'contacts', 'for-quotes'] as const;

function QuotesPageInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const workspaceCurrency = useWorkspaceCurrency(); // the quote's own metadata currency, else this
  const initialContactId = searchParams.get('contactId') || '';
  const initialDealId = searchParams.get('deal_id') || '';
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  // Opened by "New offer" (?new=1) or "Create Quote" from a deal
  // (action=create&deal_id=…).
  const [showModal, setShowModal] = useState(
    searchParams.get('new') === '1' || (searchParams.get('action') === 'create' && !!initialDealId),
  );
  // "+ New → Quote" in the header links to ?action=create (no deal_id).
  useOpenCreateParam(() => setShowModal(true));
  const [contactFilter, setContactFilter] = useState(initialContactId);
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc'|'desc'>('desc');
  const [page, setPage] = useState(0);
  // #4490: per-row send lock — a double-click used to email the customer twice.
  const [sendingQuoteId, setSendingQuoteId] = useState<string | null>(null);
  const handleSendQuote = async (quoteId: string) => {
    if (sendingQuoteId) return;
    setSendingQuoteId(quoteId);
    try {
      await fetchJsonOrThrow(`/api/tenant/offers/${quoteId}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      toast.success('Quote sent');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to send quote');
    } finally {
      setSendingQuoteId(null);
    }
  };
  const pageSize = 25;
  const [form, setForm] = useState({
    title: '', contactId: initialContactId, dealId: initialDealId, expiresAt: '',
    notes: '', terms: '', items: [{ rowId: randomUUID(), description: '', quantity: '1', unitPrice: '0' }],
    discount: '0', tax: '0',
  });

  // ?company_id= (company page "View all"): the API narrows to the company's and its contacts' quotes.
  const companyFilter = useCompanyFilter();
  const companyQs = companyFilter.companyId ? `?company_id=${encodeURIComponent(companyFilter.companyId)}` : '';
  // #1328: reads via TanStack Query (were raw fetch + useEffect). The key extends QUOTES_QUERY, so its invalidation still matches.
  const { data: quotesData, isLoading: queryLoading, error: quotesError, refetch: refetchQuotes } = useApiQuery<{ quotes?: Quote[] }>(
    [...QUOTES_QUERY, { company: companyFilter.companyId }],
    `/api/tenant/quotes${companyQs}`,
    { enabled: companyFilter.ready }, // no unfiltered read before the URL is known
  );
  const loading = queryLoading || !companyFilter.ready;
  const quotes: Quote[] = useMemo(() => quotesData?.quotes ?? [], [quotesData]);
  useEffect(() => { if (quotesError) toast.error('Failed to load quotes'); }, [quotesError]);

  // #2872: create invalidates QUOTES_QUERY, so the error that reaches this page is usually a
  // failed *refresh* of rows that are still on screen. `quotesError` alone cannot tell the two
  // apart, and the list branch treated both as an outage.
  const failed = Boolean(quotesError) && !quotesData;
  const stale = Boolean(quotesError) && Boolean(quotesData);
  // Name the server's reason ("Module not active: sales-quotes") instead of
  // only "Request failed (403)".
  const reason = (quotesError instanceof ApiQueryError ? quotesError.serverMessage : null)
    || quotesError?.message || 'no response from the server';
  const moduleBlocked = quotesError instanceof ApiQueryError
    && quotesError.status === 403
    && /module/i.test(quotesError.serverMessage ?? '');

  const { data: contactsData, error: contactsError, refetch: refetchContacts } = useApiQuery<{ data?: Array<{ id: string; first_name?: string | null; last_name?: string | null; email?: string | null }> }>(
    QUOTE_CONTACTS_QUERY,
    '/api/tenant/contacts',
  );
  const contacts: Contact[] = useMemo(() => contactOptionsFromEnvelope(contactsData), [contactsData]);
  useEffect(() => { if (contactsError) toast.error('Failed to load contacts'); }, [contactsError]);

  // The secondary read guard:panel-error-state cannot see. It feeds getContactName (every row's
  // Contact column falls back to '-') and the Contact filter (which then offers nobody).
  const contactsFailed = Boolean(contactsError) && !contactsData;
  const contactsStale = Boolean(contactsError) && Boolean(contactsData);
  const contactsReason = contactsError?.message || 'no response from the server';

  const createQuote = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/tenant/quotes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(quotePayload(form)),
      });
    },
    onSuccess: () => {
      toast.success('Quote created');
      setShowModal(false);
      setForm({ title: '', contactId: '', dealId: '', expiresAt: '', notes: '', terms: '', items: [{ rowId: randomUUID(), description: '', quantity: '1', unitPrice: '0' }], discount: '0', tax: '0' });
      queryClient.invalidateQueries({ queryKey: QUOTES_QUERY });
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to create quote'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createQuote.mutate();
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

  const filtered = quotes.filter(q =>
    (q.title.toLowerCase().includes(search.toLowerCase()) || getContactName(q.contactId).toLowerCase().includes(search.toLowerCase())) &&
    (!statusFilter || q.status === statusFilter) &&
    (!contactFilter || q.contactId === contactFilter)
  );

  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
      const aVal = sortBy === 'totalAmount' ? parseFloat(a.totalAmount || '0') : (a[sortBy as keyof Quote] ?? '');
      const bVal = sortBy === 'totalAmount' ? parseFloat(b.totalAmount || '0') : (b[sortBy as keyof Quote] ?? '');
      if (typeof aVal === 'number' && typeof bVal === 'number') return sortOrder === 'asc' ? aVal - bVal : bVal - aVal;
      return sortOrder === 'asc' ? String(aVal).localeCompare(String(bVal)) : String(bVal).localeCompare(String(aVal));
    });
  }, [filtered, sortBy, sortOrder]);

  useEffect(() => { setPage(0); }, [search, statusFilter, contactFilter]);

  const paginated = sorted.slice(page * pageSize, (page + 1) * pageSize);
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));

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
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold">Quotes</h1>
          <p className="text-xs sm:text-sm text-muted-foreground">Create and manage sales quotes</p>
        </div>
        <button onClick={() => setShowModal(true)} className="flex items-center gap-2 px-3 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700 text-xs sm:text-sm shrink-0">
          <Plus className="w-4 h-4" /> <span className="hidden sm:inline">Create Quote</span><span className="sm:hidden">New</span>
        </button>
      </div>

      <CompanyFilterChip filter={companyFilter} />

      {/* Stats (#2829, #2872) — these four numbers are computed from the list, and until now
          they carried no guard at all: under a failed read `quotes` is `[]`, so the page
          reported a firm 0 total for a tenant whose quotes it had not read. Unread renders
          unavailable, not 0 — but a failed *refresh* still has the rows, so it keeps counting
          them instead of printing — above a table it is also displaying. */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total', value: failed ? '—' : quotes.length, color: '' },
          { label: 'Accepted', value: failed ? '—' : quotes.filter(q => q.status === 'accepted').length, color: 'text-green-600' },
          { label: 'Pending', value: failed ? '—' : quotes.filter(q => ['draft','sent','viewed'].includes(q.status)).length, color: 'text-blue-600' },
          { label: 'Lost', value: failed ? '—' : quotes.filter(q => ['expired','declined'].includes(q.status)).length, color: 'text-red-600' },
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
          <input aria-label="Search quotes" type="text" placeholder="Search quotes..." value={search} onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-10 pr-4 py-2 border border-border rounded-lg bg-card text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" />
        </div>
        <div className="flex gap-2">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 border border-border rounded-lg bg-card text-xs sm:text-sm">
            <option value="">All Status</option>
            <option value="draft">Draft</option>
            <option value="sent">Sent</option>
            <option value="viewed">Viewed</option>
            <option value="accepted">Accepted</option>
            <option value="declined">Declined</option>
            <option value="expired">Expired</option>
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
        // #2872: a secondary read the guard cannot see — an unread contacts list makes every
        // row's Contact column read '-' and leaves the Contact filter with nobody to offer.
        <InlineErrorState
          message={`Failed to load contacts: ${contactsReason} — the Contact column reads “-” and the Contact filter has nobody to offer, which is not the same as these quotes having no contact.`}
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
          message={`Could not refresh the quotes, so the rows below are the last read: ${reason}`}
          onRetry={refetchQuotes}
        />
      )}
      {loading ? (
        <div className="flex items-center justify-center py-12 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading quotes...</div>
      ) : failed ? (
        <div className="space-y-2">
          <InlineErrorState message={`Failed to load quotes: ${reason}`} onRetry={refetchQuotes} />
          {moduleBlocked && (
            <p className="text-sm text-muted-foreground">
              The Quotes module is not enabled for this workspace.{' '}
              <Link href="/tenant/modules" className="text-violet-600 hover:underline">Open Modules</Link>
            </p>
          )}
        </div>
      ) : filtered.length === 0 ? (
        // #2872: rows exist but the search or filters hide them, so this is not the "none yet" state.
        quotes.length > 0 ? (
          <EmptyState type="search" title="No quote matches this search" description={`${quotes.length} ${quotes.length === 1 ? 'quote is' : 'quotes are'} hidden by your search or filters.`} actionLabel="Clear search" onAction={() => { setSearch(''); setStatusFilter(''); setContactFilter(''); }} />
        ) : (
          <EmptyState icon={FileText} title="No quotes found" description="Create a quote to send pricing to a customer." actionLabel="Create quote" onAction={() => setShowModal(true)} />
        )
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto -mx-4 px-4 sm:-mx-0 sm:px-0">
            <table className="w-full min-w-[650px]">
              <thead className="border-b border-border bg-muted/30">
                <tr>
                  <SortHeader field="quoteNumber">Quote #</SortHeader>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Contact</th>
                  <SortHeader field="title"><span className="hidden sm:inline">Title</span></SortHeader>
                  <SortHeader field="totalAmount">Amount</SortHeader>
                  <SortHeader field="expiresAt"><span className="hidden md:inline">Expires</span></SortHeader>
                  <SortHeader field="status"><span className="hidden sm:inline">Status</span></SortHeader>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {paginated.map((quote) => (
                  <tr key={quote.id} className="hover:bg-accent/30 transition-colors">
                    <td className="px-4 py-3 font-mono text-xs">{quote.quoteNumber || '-'}</td>
                    <td className="px-4 py-3 text-xs">{getContactName(quote.contactId)}</td>
                    <td className="px-4 py-3 text-xs hidden sm:table-cell">{quote.title}</td>
                    <td className="px-4 py-3 text-xs font-semibold">{formatMoney(quote.totalAmount || '0', quoteCurrencyFromMetadata(quote.metadata, workspaceCurrency))}</td>
                    <td className="px-4 py-3 text-xs text-muted-foreground hidden md:table-cell">{quote.expiresAt ? formatDate(quote.expiresAt) : '-'}</td>
                    <td className="px-4 py-3 hidden sm:table-cell">
                      <span className={`px-2 py-1 text-[11px] rounded-full font-medium ${statusColors[quote.status] || 'bg-muted text-muted-foreground'}`}>{quote.status}</span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex gap-1">
                        <button onClick={() => router.push(`/tenant/quotes/${quote.id}`)} className="p-1.5 hover:bg-accent rounded transition-colors" title="View" aria-label="View quote"><FileText className="w-3.5 h-3.5" /></button>
                        <button onClick={() => void handleSendQuote(quote.id)} disabled={sendingQuoteId !== null} aria-busy={sendingQuoteId === quote.id} className="p-1.5 hover:bg-accent rounded transition-colors disabled:opacity-50 disabled:pointer-events-none" title="Send" aria-label="Send quote"><Send className="w-3.5 h-3.5" /></button>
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
                Showing <span className="font-semibold text-foreground">{page * pageSize + 1}–{Math.min((page + 1) * pageSize, sorted.length)}</span> of <span className="font-semibold text-foreground">{sorted.length}</span> quotes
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

      {/* Modal */}
      <Dialog open={showModal} onOpenChange={(open) => { if (!open) setShowModal(false); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-0 gap-0">
            <DialogHeader className="p-4 border-b">
              <DialogTitle className="text-base sm:text-lg">Create Quote</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSubmit} className="p-4 space-y-4">
              <div>
                <label htmlFor="qtl-contact" className="block text-sm font-medium mb-1">Contact</label>
                {contactsFailed ? (
                  <InlineErrorState message={`Failed to load contacts, so there is nobody to pick from: ${contactsReason}. That is not the same as the tenant having no contacts saved.`} onRetry={refetchContacts} />
                ) : (
                  <>
                    {contactsStale && (
                      <InlineErrorState className="mb-1.5" message={`Could not refresh the contacts, so the names below are the last read: ${contactsReason}`} onRetry={refetchContacts} />
                    )}
                    <select id="qtl-contact" value={form.contactId} onChange={(e) => setForm({ ...form, contactId: e.target.value })}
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
                <span className="block text-sm font-medium mb-1">Deal</span>
                <RecordPicker
                  kind="deal"
                  value={form.dealId}
                  onChange={(id) => setForm({ ...form, dealId: id })}
                  placeholder="Link a deal (optional)…"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="qtl-title" className="block text-sm font-medium mb-1">Title *</label>
                  <input id="qtl-title" type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
                <div>
                  <label htmlFor="qtl-expires-at" className="block text-sm font-medium mb-1">Expires At</label>
                  <input id="qtl-expires-at" type="date" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
              </div>

              <div role="group" aria-labelledby="qtl-line-items">
                <span className="block text-sm font-medium mb-2" id="qtl-line-items">Line Items</span>
                {form.items.map((item, idx) => (
                  <div key={item.rowId ?? idx} className="flex flex-col sm:flex-row gap-2 mb-2">
                    <input type="text" aria-label={`Line item ${idx + 1} description`} placeholder="Description" value={item.description} onChange={(e) => updateItem(idx, 'description', e.target.value)}
                      className="flex-1 px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                    <div className="flex gap-2">
                      <input type="number" aria-label={`Line item ${idx + 1} quantity`} min="0" step="any" placeholder="Qty" value={item.quantity} onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                        className="w-20 px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                      <input type="number" aria-label={`Line item ${idx + 1} price`} min="0" step="any" placeholder="Price" value={item.unitPrice} onChange={(e) => updateItem(idx, 'unitPrice', e.target.value)}
                        className="w-24 px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                      <button type="button" onClick={() => removeItem(idx)} aria-label={`Remove line item ${idx + 1}`} className="p-2 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"><X className="w-4 h-4" /></button>
                    </div>
                  </div>
                ))}
                <button type="button" onClick={addItem} className="text-sm text-violet-600 hover:underline">+ Add Item</button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="qtl-discount" className="block text-sm font-medium mb-1">Discount ($)</label>
                  <input id="qtl-discount" type="number" min="0" step="any" value={form.discount} onChange={(e) => setForm({ ...form, discount: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
                <div>
                  <label htmlFor="qtl-tax" className="block text-sm font-medium mb-1">Tax ($)</label>
                  <input id="qtl-tax" type="number" min="0" step="any" value={form.tax} onChange={(e) => setForm({ ...form, tax: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
              </div>

              <div>
                <label htmlFor="qtl-terms" className="block text-sm font-medium mb-1">Terms</label>
                <textarea id="qtl-terms" value={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.value })} rows={2}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
              </div>

              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="flex-1 px-4 py-2 border border-border rounded-lg text-sm font-medium hover:bg-accent">Cancel</button>
                <button type="submit" disabled={createQuote.isPending} className="flex-1 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-semibold hover:bg-violet-700 disabled:opacity-60 disabled:cursor-not-allowed">{createQuote.isPending ? 'Creating…' : 'Create Quote'}</button>
              </div>
            </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
