/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { randomUUID } from '@/lib/uuid';
import { useState, useEffect, useMemo, Suspense } from 'react';
import Link from 'next/link';
import { contactOptionsFromEnvelope } from '@/lib/contacts/list-options';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery, ApiQueryError } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { useRouter, useSearchParams } from 'next/navigation';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { convertOrderToInvoice } from '@/lib/billing/convert-order';
import { Plus, Search, Package, X, FileText, Loader2 } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { orderPayload } from '@/lib/billing/create-payloads';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface Contact { id: string; firstName: string; lastName: string; email: string | null; }
interface Order {
  id: string;
  orderNumber: string;
  title: string | null;
  status: string;
  orderDate: string;
  expectedDeliveryDate: string | null;
  totalAmount: string;
  contactId: string | null;
  invoiceId?: string | null;
}

const statusColors: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  confirmed: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  processing: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400',
  shipped: 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400',
  delivered: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  cancelled: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
};

export default function OrdersPage() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center p-4 sm:p-6 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading...</div>}>
      <OrdersPageInner />
    </Suspense>
  );
}

const ORDERS_QUERY = ['tenant', 'orders'] as const;
const ORDER_CONTACTS_QUERY = ['tenant', 'contacts', 'for-orders'] as const;

function OrdersPageInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const initialContactId = searchParams.get('contactId') || '';
  // Quote detail's "Convert to Order" links here with the quote id; this page
  // used to ignore the parameter, so the button landed on an empty order list.
  const fromQuoteId = searchParams.get('fromQuote') || '';
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [contactFilter, setContactFilter] = useState(initialContactId);
  const [sortBy, setSortBy] = useState('orderDate');
  const [sortOrder, setSortOrder] = useState<'asc'|'desc'>('desc');
  const [page, setPage] = useState(0);
  const [showModal, setShowModal] = useState(false);
  const pageSize = 25;
  const [form, setForm] = useState({
    title: '',
    contactId: initialContactId,
    orderDate: new Date().toISOString().split('T')[0],
    expectedDeliveryDate: '',
    notes: '',
    items: [{ rowId: randomUUID(), description: '', quantity: '1', unitPrice: '0' }],
    quoteId: '',
  });

  // Prefill the create modal from the quote the "Convert to Order" button names.
  // The read is the same `{ data, line_items }` the quote detail page consumes.
  useEffect(() => {
    if (!fromQuoteId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchJsonOrThrow<{
          data: { title: string; contactId: string | null };
          line_items?: Array<{ description: string | null; quantity: string; unitPrice: string }>;
        }>(`/api/tenant/quotes/${fromQuoteId}`);
        if (cancelled) return;
        setForm(f => ({
          ...f,
          title: res.data.title,
          contactId: res.data.contactId || f.contactId,
          quoteId: fromQuoteId,
          items: (res.line_items ?? []).map(li => ({
            rowId: randomUUID(),
            description: li.description ?? '',
            quantity: li.quantity,
            unitPrice: li.unitPrice,
          })),
        }));
        setShowModal(true);
      } catch {
        if (!cancelled) toast.error('Could not load the quote for this order');
      }
    })();
    return () => { cancelled = true; };
  }, [fromQuoteId]);

  // #1328: reads via TanStack Query (were raw fetch + useEffect).
  const { data: ordersData, isLoading: loading, error: ordersError, refetch: refetchOrders } = useApiQuery<{ orders?: Order[] }>(
    ORDERS_QUERY,
    '/api/tenant/orders',
  );
  const orders: Order[] = useMemo(() => ordersData?.orders ?? [], [ordersData]);
  useEffect(() => { if (ordersError) toast.error('Failed to load orders'); }, [ordersError]);

  // #2872: create invalidates ORDERS_QUERY, so the error that reaches this page is usually a
  // failed *refresh* of rows that are still on screen. `ordersError` alone cannot tell the two
  // apart, and the list branch treated both as an outage — deleting the rows the operator was
  // working on, one second after they saved an order.
  const failed = Boolean(ordersError) && !ordersData;
  const stale = Boolean(ordersError) && Boolean(ordersData);
  const reason = (ordersError instanceof ApiQueryError ? ordersError.serverMessage : null)
    || ordersError?.message || 'no response from the server';
  const moduleBlocked = ordersError instanceof ApiQueryError
    && ordersError.status === 403
    && /module/i.test(ordersError.serverMessage ?? '');

  const { data: contactsData, error: contactsError, refetch: refetchContacts } = useApiQuery<{ data?: Array<{ id: string; first_name?: string | null; last_name?: string | null; email?: string | null }> }>(
    ORDER_CONTACTS_QUERY,
    '/api/tenant/contacts',
  );
  const contacts: Contact[] = useMemo(() => contactOptionsFromEnvelope(contactsData), [contactsData]);
  useEffect(() => { if (contactsError) toast.error('Failed to load contacts'); }, [contactsError]);

  // The contacts read is the secondary one, which guard:panel-error-state cannot see at all:
  // it feeds getContactName (so every row's Contact column falls back to '-') and the Contact
  // filter (so it offers nobody). Same three states, because "no contacts" and "contacts
  // unread" are different facts about the tenant.
  const contactsFailed = Boolean(contactsError) && !contactsData;
  const contactsStale = Boolean(contactsError) && Boolean(contactsData);
  const contactsReason = contactsError?.message || 'no response from the server';

  const createOrder = useMutation({
    mutationFn: async () => {
      // #3408: canonical client throws on a refused create with the server's message.
      await fetchJsonOrThrow('/api/tenant/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(orderPayload(form)),
      });
    },
    onSuccess: () => {
      toast.success('Order created successfully');
      setShowModal(false);
      setForm({ title: '', contactId: '', orderDate: new Date().toISOString().split('T')[0], expectedDeliveryDate: '', notes: '', items: [{ rowId: randomUUID(), description: '', quantity: '1', unitPrice: '0' }], quoteId: '' });
      queryClient.invalidateQueries({ queryKey: ORDERS_QUERY });
    },
    onError: () => toast.error('Failed to create order'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createOrder.mutate();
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

  const filtered = orders.filter(o =>
    (o.orderNumber.toLowerCase().includes(search.toLowerCase()) || getContactName(o.contactId).toLowerCase().includes(search.toLowerCase())) &&
    (!statusFilter || o.status === statusFilter) &&
    (!contactFilter || o.contactId === contactFilter)
  );

  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
      const aVal = sortBy === 'totalAmount' ? parseFloat(a.totalAmount) : (a[sortBy as keyof Order] ?? '');
      const bVal = sortBy === 'totalAmount' ? parseFloat(b.totalAmount) : (b[sortBy as keyof Order] ?? '');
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

  const totalRevenue = orders.reduce((sum, o) => sum + parseFloat(o.totalAmount), 0).toFixed(2);

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold">Orders</h1>
          <p className="text-xs sm:text-sm text-muted-foreground">Track and manage orders</p>
        </div>
        <button onClick={() => setShowModal(true)} className="flex items-center gap-2 px-3 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700 text-xs sm:text-sm shrink-0">
          <Plus className="w-4 h-4" /> <span className="hidden sm:inline">Create Order</span><span className="sm:hidden">New</span>
        </button>
      </div>

      {/* Stats — every number here is computed from the list, so a failed read would report
          this tenant's orders and revenue as zero (#2829). Unread renders unavailable, not 0.
          #2872: the dash is for an unread list only — a failed refresh still has the rows, and
          printing — above rows we are also counting contradicts the page itself. */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {[
          { label: 'Total', value: failed ? '—' : orders.length, color: '' },
          { label: 'Processing', value: failed ? '—' : orders.filter(o => o.status === 'processing').length, color: 'text-indigo-600' },
          { label: 'Shipped', value: failed ? '—' : orders.filter(o => o.status === 'shipped').length, color: 'text-violet-600' },
          { label: 'Delivered', value: failed ? '—' : orders.filter(o => o.status === 'delivered').length, color: 'text-green-600' },
          { label: 'Revenue', value: failed ? '—' : `$${totalRevenue}`, color: 'text-emerald-600' },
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
          <input aria-label="Search orders" type="text" placeholder="Search orders..." value={search} onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-10 pr-4 py-2 border border-border rounded-lg bg-card text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" />
        </div>
        <div className="flex gap-2">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 border border-border rounded-lg bg-card text-xs sm:text-sm">
            <option value="">All Status</option>
            <option value="pending">Pending</option>
            <option value="draft">Draft</option>
            <option value="confirmed">Confirmed</option>
            <option value="processing">Processing</option>
            <option value="shipped">Shipped</option>
            <option value="delivered">Delivered</option>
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
        // #2872: the guard cannot see a secondary read. This one is invisible in a worse way
        // than a missing list — getContactName falls back to '-' for every row and the Contact
        // filter offers nobody, so the page looks like orders with no contact on file.
        <InlineErrorState
          message={`Failed to load contacts: ${contactsReason} — the Contact column reads “-” and the Contact filter has nobody to offer, which is not the same as these orders having no contact.`}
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
          message={`Could not refresh the orders, so the rows below are the last read: ${reason}`}
          onRetry={refetchOrders}
        />
      )}
      {loading ? (
        <div className="flex items-center justify-center py-12 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading orders...</div>
      ) : failed ? (
        <div className="space-y-2">
          <InlineErrorState message={`Failed to load orders: ${reason}`} onRetry={refetchOrders} />
          {moduleBlocked && (
            <p className="text-sm text-muted-foreground">
              The Orders module is not enabled for this workspace.{' '}
              <Link href="/tenant/modules" className="text-violet-600 hover:underline">Open Modules</Link>
            </p>
          )}
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Package className="w-10 h-10 mx-auto mb-3 text-muted-foreground/30" />
          {orders.length > 0 ? (
            // #2872: the read returned rows and the search or filters dropped them. "No orders
            // found" describes a tenant with no orders, which the read just disproved.
            <p className="text-sm font-medium">No order matches this search — the read returned {orders.length}</p>
          ) : (
            <p className="text-sm font-medium">No orders found</p>
          )}
        </div>
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto -mx-4 px-4 sm:-mx-0 sm:px-0">
            <table className="w-full min-w-[700px]">
              <thead className="border-b border-border bg-muted/30">
                <tr>
                  <SortHeader field="orderNumber">Order #</SortHeader>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Contact</th>
                  <SortHeader field="title"><span className="hidden sm:inline">Title</span></SortHeader>
                  <SortHeader field="orderDate"><span className="hidden md:inline">Date</span></SortHeader>
                  <SortHeader field="totalAmount">Amount</SortHeader>
                  <SortHeader field="status"><span className="hidden sm:inline">Status</span></SortHeader>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {paginated.map((order) => (
                  <tr key={order.id} className="hover:bg-accent/30 transition-colors">
                    <td className="px-4 py-3 font-mono text-xs">
                      <Link href={`/tenant/orders/${order.id}`} className="text-violet-600 hover:underline">{order.orderNumber}</Link>
                    </td>
                    <td className="px-4 py-3 text-xs">{getContactName(order.contactId)}</td>
                    <td className="px-4 py-3 text-xs hidden sm:table-cell">{order.title || '-'}</td>
                    <td className="px-4 py-3 text-xs text-muted-foreground hidden md:table-cell">{formatDate(order.orderDate)}</td>
                    <td className="px-4 py-3 text-xs font-semibold">${parseFloat(order.totalAmount).toFixed(2)}</td>
                    <td className="px-4 py-3 hidden sm:table-cell">
                      <span className={`px-2 py-1 text-[11px] rounded-full font-medium ${statusColors[order.status] || 'bg-muted text-muted-foreground'}`}>
                        {order.status}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        // Was: opened the *order* create modal under a "Create Invoice" title.
                        onClick={() => confirmThen(`Create an invoice from order ${order.orderNumber}?`, async () => {
                          try {
                            const data = await convertOrderToInvoice(order.id);
                            toast.success(`Invoice ${data.invoiceNumber} created`);
                            router.push(`/tenant/invoices/${data.invoiceId}`);
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : 'Failed to create invoice');
                          }
                        }, 'always', 'Create invoice')}
                        disabled={Boolean(order.invoiceId) || order.status === 'cancelled' || order.status === 'refunded'}
                        className="p-1.5 hover:bg-accent rounded transition-colors text-violet-600 disabled:opacity-40 disabled:cursor-not-allowed"
                        title={order.invoiceId ? 'Already invoiced' : 'Create Invoice'}
                        aria-label={order.invoiceId ? 'Already invoiced' : `Create invoice from order ${order.orderNumber}`}
                      ><FileText className="w-3.5 h-3.5" /></button>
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
                Showing <span className="font-semibold text-foreground">{page * pageSize + 1}–{Math.min((page + 1) * pageSize, sorted.length)}</span> of <span className="font-semibold text-foreground">{sorted.length}</span> orders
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
              <DialogTitle className="text-base sm:text-lg">Create Order</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSubmit} className="p-4 space-y-4">
              <div>
                <label htmlFor="ordl-contact" className="block text-sm font-medium mb-1">Contact</label>
                {contactsFailed ? (
                  <InlineErrorState message={`Failed to load contacts, so there is nobody to pick from: ${contactsReason}. That is not the same as the tenant having no contacts saved.`} onRetry={refetchContacts} />
                ) : (
                  <>
                    {contactsStale && (
                      <InlineErrorState className="mb-1.5" message={`Could not refresh the contacts, so the names below are the last read: ${contactsReason}`} onRetry={refetchContacts} />
                    )}
                    <select id="ordl-contact" value={form.contactId} onChange={(e) => setForm({ ...form, contactId: e.target.value })}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm">
                      <option value="">Select contact...</option>
                      {contacts.map(c => (
                        <option key={c.id} value={c.id}>{c.firstName} {c.lastName} {c.email ? `(${c.email})` : ''}</option>
                      ))}
                    </select>
                    {contacts.length === 0 && (
                      <p className="text-xs text-muted-foreground mt-1">No contacts saved yet — the list read back empty.</p>
                    )}
                  </>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="ordl-title" className="block text-sm font-medium mb-1">Title</label>
                  <input id="ordl-title" type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
                <div>
                  <label htmlFor="ordl-order-date" className="block text-sm font-medium mb-1">Order Date *</label>
                  <input id="ordl-order-date" type="date" value={form.orderDate} onChange={(e) => setForm({ ...form, orderDate: e.target.value })} required
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
              </div>
              <div>
                <label htmlFor="ordl-expected-delivery" className="block text-sm font-medium mb-1">Expected Delivery</label>
                <input id="ordl-expected-delivery" type="date" value={form.expectedDeliveryDate} onChange={(e) => setForm({ ...form, expectedDeliveryDate: e.target.value })}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
              </div>
              
              <div>
                <label htmlFor="ordl-order-items" className="block text-sm font-medium mb-2">Order Items</label>
                {form.items.map((item, idx) => (
                  <div key={item.rowId ?? idx} className="flex flex-col sm:flex-row gap-2 mb-2">
                    <input id="ordl-order-items" type="text" placeholder="Item description" value={item.description} onChange={(e) => updateItem(idx, 'description', e.target.value)}
                      className="flex-1 px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                    <div className="flex gap-2">
                      <input aria-label="Qty" type="number" min="0" step="any" placeholder="Qty" value={item.quantity} onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                        className="w-20 px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                      <input aria-label={`Line item ${idx + 1} unit price`} type="number" min="0" step="any" placeholder="$" value={item.unitPrice} onChange={(e) => updateItem(idx, 'unitPrice', e.target.value)}
                        className="w-24 px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                      <button type="button" onClick={() => removeItem(idx)} aria-label="Remove line item" className="p-2 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"><X className="w-4 h-4" /></button>
                    </div>
                  </div>
                ))}
                <button type="button" onClick={addItem} className="text-sm text-violet-600 hover:underline">+ Add Item</button>
              </div>

              <div>
                <label htmlFor="ordl-notes" className="block text-sm font-medium mb-1">Notes</label>
                <textarea id="ordl-notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
              </div>

              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="flex-1 px-4 py-2 border border-border rounded-lg text-sm font-medium hover:bg-accent">Cancel</button>
                <button type="submit" className="flex-1 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-semibold hover:bg-violet-700">Create Order</button>
              </div>
            </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
