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
import InlineErrorState from '@/components/shared/inline-error-state';
import { ArrowLeft, User, Clock, MessageSquare, Trash2, Send,
  Building2, Briefcase, Receipt, Mail, ExternalLink
} from 'lucide-react';
import Link from 'next/link';
import { cn, formatDate, formatRelativeTime } from '@/lib/utils';
import { canTransitionTicket } from '@/lib/tickets';
import toast from 'react-hot-toast';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { RecordPicker } from '@/components/tenant/record-picker';

interface CustomerDeal {
  id: string;
  title: string;
  amount: string | null;
  stage_name: string | null;
  created_at: string;
}

interface CustomerInvoice {
  id: string;
  invoice_number: string;
  status: string;
  total_amount: string | null;
  currency: string | null;
  issue_date: string | null;
  due_date: string | null;
}

interface CustomerHistory {
  contact_id: string | null;
  contact_name: string | null;
  contact_email: string | null;
  company_id: string | null;
  company_name: string | null;
  deals: CustomerDeal[];
  invoices: CustomerInvoice[];
}

interface TicketDetail {
  id: string;
  subject: string;
  body: string;
  status: string;
  priority: string;
  category: string;
  created_at: string;
  first_name: string | null;
  last_name: string | null;
  assigned_name: string | null;
  replies?: { id: string; body: string; created_at: string; author_name: string; is_internal: boolean }[];
  customer?: CustomerHistory;
}

interface TicketResponse { data: TicketDetail }

export default function TicketDetailPage() {
  const params = useParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [replyText, setReplyText] = useState('');

  const ticketId = params['id'] as string;
  const TICKET_QUERY = ['tenant', 'tickets', ticketId] as const;

  // #1328: detail read via TanStack Query. Replies and the Customer History aside ride on
  // this one response, so one refused refresh is stale for the whole page — there is no
  // second read to retry by accident.
  const { data, isLoading: loading, error, refetch } = useApiQuery<TicketResponse>(
    TICKET_QUERY,
    `/api/tenant/tickets/${ticketId}`,
    { enabled: !!ticketId },
  );
  const ticket = data?.data;

  // #2872: sending a reply and changing the status both end in
  // invalidateQueries(TICKET_QUERY) — this exact key — so the flag is usually set over
  // the ticket still on screen. It used to toast and then `router.push('/tenant/tickets')`,
  // which threw the record the operator was working on away and landed them on a list whose
  // own read may also have been refused. `failed` is the never-answered outage; `stale`
  // keeps the ticket, its replies and the customer aside and says they are the last read.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const invalidate = () => queryClient.invalidateQueries({ queryKey: TICKET_QUERY });
  const linkContact = useMutation({
    mutationFn: (contactId: string) => fetchJsonOrThrow(`/api/tenant/tickets/${ticketId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contact_id: contactId }),
    }),
    onSuccess: () => { toast.success('Ticket linked to the contact'); invalidate(); },
    onError: (e: Error) => toast.error(e.message || 'Could not link the contact'),
  });

  const replyMutation = useMutation({
    mutationFn: async (body: string) => {
      return fetchJsonOrThrow<{ email_sent?: boolean; email_error?: string }>(`/api/tenant/tickets/${ticketId}/replies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
    },
    onSuccess: (res) => {
      if (res?.email_sent) {
        toast.success('Reply sent to the customer');
      } else {
        // The reply IS saved; only the outbound mail is not. Do not say "sent".
        toast(`Reply saved, but no email was sent${res?.email_error ? `: ${res.email_error}` : ''}`);
      }
      setReplyText(''); invalidate();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to send'),
  });

  const statusMutation = useMutation({
    mutationFn: async (status: string) => {
      await fetchJsonOrThrow(`/api/tenant/tickets/${ticketId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      return status;
    },
    onSuccess: (status) => { toast.success(`Status: ${status}`); invalidate(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to update'),
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow(`/api/tenant/tickets/${ticketId}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Deleted'); router.push('/tenant/tickets'); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete'),
  });

  const sending = replyMutation.isPending;

  const sendReply = () => {
    if (!replyText.trim()) { toast.error('Reply cannot be empty'); return; }
    replyMutation.mutate(replyText);
  };

  const updateStatus = (status: string) => statusMutation.mutate(status);

  const deleteTicket = async () => {
    await confirmThen('Delete this ticket?', async () => {
      deleteMutation.mutate();
    });
  };

  if (loading) return (
    <div className="space-y-4 animate-fade-in">
      <div className="h-8 w-48 bg-muted rounded animate-pulse" />
      <div className="h-4 w-96 bg-muted rounded animate-pulse" />
      <div className="h-32 bg-muted rounded-xl animate-pulse" />
    </div>
  );

  // The read never answered. Nothing here may act as though a ticket were on screen: no
  // reply box, no status buttons, no delete — each of them writes against an id this
  // session has only failed to read.
  if (failed) return (
    <div className="space-y-4 animate-fade-in">
      <button onClick={() => router.push('/tenant/tickets')}
        className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors">
        <ArrowLeft className="w-4 h-4" /> Back to tickets
      </button>
      <InlineErrorState message={`Failed to load ticket: ${reason}`} onRetry={refetch} />
    </div>
  );

  // The read answered and there is no ticket in it. Reachable only through a 2xx with an
  // empty body, so it says so plainly — and a refused refresh on top of it still carries
  // the caveat rather than silently claiming the ticket is gone.
  if (!ticket) return (
    <div className="space-y-4 animate-fade-in">
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so this page is the last read: ${reason}. The ticket may have been deleted since it last answered — that is not the same as never loading.`}
          onRetry={refetch}
        />
      )}
      <div className="text-center py-12">
        <p className="text-lg font-semibold">Ticket not found</p>
        <button onClick={() => router.push('/tenant/tickets')}
          className="text-sm text-violet-600 hover:underline mt-2 inline-block">Back to tickets</button>
      </div>
    </div>
  );

  const statusColor: Record<string, string> = {
    open: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
    in_progress: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
    resolved: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
    closed: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-400',
  };

  const fmtMoney = (amount: string | null, currency: string | null) => {
    const n = Number(amount ?? 0);
    if (!Number.isFinite(n)) return String(amount ?? '');
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'USD' }).format(n);
    } catch {
      return `${currency || ''} ${n.toLocaleString()}`.trim();
    }
  };

  const invoiceStatusColor: Record<string, string> = {
    paid: 'text-emerald-600',
    overdue: 'text-red-600',
    draft: 'text-muted-foreground',
    sent: 'text-blue-600',
  };

  const customer = ticket.customer;
  const hasCustomer = !!(customer && (customer.contact_id || customer.company_id));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-fade-in items-start">
      <div className="lg:col-span-2 space-y-6">
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the ticket below is the last read: ${reason}. A reply you just sent or a status you just changed may not be reflected here; the replies and the customer panel came back with this same response.`}
          onRetry={refetch}
        />
      )}
      {/* Back button + actions */}
      <div className="flex items-center justify-between">
        <button onClick={() => router.push('/tenant/tickets')}
          className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors">
          <ArrowLeft className="w-4 h-4" /> Back to tickets
        </button>
        <div className="flex items-center gap-2">
          {['open', 'in_progress', 'resolved', 'closed'].map(s => {
            // #3407: the PATCH now refuses a move the registry does not allow
            // (e.g. closed → resolved), so do not offer it as a live button.
            const allowed = canTransitionTicket(ticket.status, s);
            return (
              <button key={s} onClick={() => updateStatus(s)} disabled={!allowed}
                title={allowed ? undefined : `Cannot move a ${ticket.status.replace('_', ' ')} ticket to ${s.replace('_', ' ')}`}
                className={cn('px-3 py-1.5 text-xs font-medium rounded-lg border transition-all capitalize',
                  ticket.status === s
                    ? 'bg-violet-600 border-violet-600 text-white'
                    : 'border-border text-muted-foreground hover:bg-accent',
                  !allowed && 'opacity-40 cursor-not-allowed hover:bg-transparent'
                )}>
                {s.replace('_', ' ')}
              </button>
            );
          })}
          <button onClick={deleteTicket} aria-label="Delete ticket" className="p-2 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/20 text-muted-foreground hover:text-red-600 transition-colors">
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Ticket header */}
      <div className="bg-card border border-border rounded-2xl p-6 shadow-sm">
        <div className="flex items-center gap-2 mb-3">
          <span className={cn('text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full', statusColor[ticket.status])}>
            {ticket.status.replace('_', ' ')}
          </span>
          <span className={cn('text-[11px] font-bold uppercase tracking-wider', ticket.priority === 'urgent' ? 'text-red-600' : ticket.priority === 'high' ? 'text-orange-600' : 'text-muted-foreground')}>
            {ticket.priority}
          </span>
          <span className="text-xs text-muted-foreground">• {ticket.category}</span>
        </div>
        <h1 className="text-xl font-bold mb-4">{ticket.subject}</h1>
        {ticket.body && <p className="text-sm text-muted-foreground whitespace-pre-wrap mb-4">{ticket.body}</p>}
        <div className="flex items-center gap-4 text-xs text-muted-foreground border-t border-border pt-4">
          <span className="flex items-center gap-1"><User className="w-3 h-3" />{ticket.first_name ? `${ticket.first_name} ${ticket.last_name || ''}` : 'System'}</span>
          <span className="flex items-center gap-1"><MessageSquare className="w-3 h-3" />{ticket.assigned_name ? `Assigned: ${ticket.assigned_name}` : 'Unassigned'}</span>
          <span className="flex items-center gap-1"><Clock className="w-3 h-3" />{formatDate(ticket.created_at)}</span>
        </div>
      </div>

      {/* Replies */}
      <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-sm">
        <div className="p-4 border-b border-border">
          <h2 className="font-semibold text-sm flex items-center gap-2"><MessageSquare className="w-4 h-4" /> Replies</h2>
        </div>
        <div className="divide-y divide-border max-h-[400px] overflow-y-auto">
          {(ticket.replies?.length || 0) === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground">No replies yet</div>
          ) : ticket.replies?.map((reply) => (
            <div key={reply.id} className={cn('p-4', reply.is_internal && 'bg-amber-50/50 dark:bg-amber-950/10')}>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold">{reply.author_name}{reply.is_internal && <span className="text-amber-600 ml-1">(Internal)</span>}</span>
                <span className="text-[11px] text-muted-foreground">{formatRelativeTime(reply.created_at)}</span>
              </div>
              <p className="text-sm whitespace-pre-wrap">{reply.body}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Reply form */}
      <div className="bg-card border border-border rounded-2xl p-4 shadow-sm">
        <textarea
          value={replyText}
          onChange={e => setReplyText(e.target.value)}
          placeholder="Write a reply..."
          rows={3}
          required
          aria-required="true"
          className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 resize-none mb-3"
          onKeyDown={e => { if (e.metaKey && e.key === 'Enter') { e.preventDefault(); sendReply(); } }}
        />
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-muted-foreground">⌘Enter to send</span>
          <button onClick={sendReply} disabled={sending || !replyText.trim()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors">
            <Send className="w-3.5 h-3.5" />{sending ? 'Sending...' : 'Send Reply'}
          </button>
        </div>
      </div>
      </div>

      {/* Customer History panel (#1813) — surfaces the customer's company,
          deals and invoices so support has sales/billing context inline. */}
      <aside className="lg:col-span-1 space-y-4 lg:sticky lg:top-6">
        <div className="bg-card border border-border rounded-2xl shadow-sm overflow-hidden">
          <div className="p-4 border-b border-border">
            <h2 className="font-semibold text-sm flex items-center gap-2">
              <User className="w-4 h-4" /> Customer History
            </h2>
          </div>

          {!hasCustomer ? (
            <div className="p-6 text-center text-xs text-muted-foreground space-y-3">
              <p>This ticket isn&apos;t linked to a contact or company.</p>
              {/* Flow review: link it here so it shows on the customer's page. */}
              <RecordPicker kind="contact" value="" placeholder="Link a contact…" onChange={(contactId) => {
                if (contactId) linkContact.mutate(contactId);
              }} />
            </div>
          ) : (
            <div className="divide-y divide-border">
              {/* Contact + company */}
              <div className="p-4 space-y-2">
                {customer?.contact_id && (
                  <Link href={`/tenant/contacts/${customer.contact_id}`}
                    className="flex items-center gap-2 text-sm hover:text-violet-600 transition-colors group">
                    <User className="w-3.5 h-3.5 text-muted-foreground" />
                    <span className="font-medium">{customer.contact_name || 'Contact'}</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                  </Link>
                )}
                {customer?.contact_email && (
                  <a href={`mailto:${customer.contact_email}`}
                    className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors">
                    <Mail className="w-3.5 h-3.5" />{customer.contact_email}
                  </a>
                )}
                {customer?.company_id && (
                  <Link href={`/tenant/companies/${customer.company_id}`}
                    className="flex items-center gap-2 text-sm hover:text-violet-600 transition-colors group">
                    <Building2 className="w-3.5 h-3.5 text-muted-foreground" />
                    <span className="font-medium">{customer.company_name || 'Company'}</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                  </Link>
                )}
              </div>

              {/* Deals */}
              <div className="p-4">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
                  <Briefcase className="w-3.5 h-3.5" /> Deals ({customer?.deals.length || 0})
                </h3>
                {(customer?.deals.length || 0) === 0 ? (
                  <p className="text-xs text-muted-foreground">No deals for this customer.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {customer?.deals.map((d) => (
                      <li key={d.id}>
                        <Link href={`/tenant/deals/${d.id}`}
                          className="flex items-center justify-between gap-2 text-xs rounded-lg px-2 py-1.5 hover:bg-accent transition-colors group">
                          <span className="truncate">
                            <span className="font-medium">{d.title}</span>
                            {d.stage_name && <span className="text-muted-foreground"> · {d.stage_name}</span>}
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums">{fmtMoney(d.amount, null)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Invoices */}
              <div className="p-4">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
                  <Receipt className="w-3.5 h-3.5" /> Invoices ({customer?.invoices.length || 0})
                </h3>
                {(customer?.invoices.length || 0) === 0 ? (
                  <p className="text-xs text-muted-foreground">No invoices for this customer.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {customer?.invoices.map((inv) => (
                      <li key={inv.id}>
                        <Link href={`/tenant/invoices/${inv.id}`}
                          className="flex items-center justify-between gap-2 text-xs rounded-lg px-2 py-1.5 hover:bg-accent transition-colors">
                          <span className="truncate">
                            <span className="font-medium">{inv.invoice_number}</span>
                            <span className={cn('ml-1.5 capitalize', invoiceStatusColor[inv.status] || 'text-muted-foreground')}>
                              · {inv.status}
                            </span>
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums">{fmtMoney(inv.total_amount, inv.currency)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
