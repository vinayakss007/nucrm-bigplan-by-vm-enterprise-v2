/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useMemo, Suspense } from 'react';
import { PageHeader } from '@/components/shared/page-header';
import Link from 'next/link';
import { contactOptionsFromEnvelope } from '@/lib/contacts/list-options';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { useSearchParams } from 'next/navigation';
import { Plus, Search, FileText, Calendar, DollarSign, User, Loader2, Clock } from 'lucide-react';
import { EmptyState } from '@/components/shared/empty-state';
import { cn, formatDate } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import toast from 'react-hot-toast';
import { CONTRACT_TYPES, CONTRACT_TYPE_LABELS } from '@/lib/api/schemas/billing';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { formatMoney } from '@/lib/currency';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

interface Contact { id: string; firstName: string; lastName: string; email: string | null; }
interface Contract {
  id: string;
  title: string;
  contractNumber: string | null;
  contractType: string;
  status: string;
  startDate: string;
  endDate: string | null;
  totalValue: string | null;
  contactId: string | null;
}

const statusColors: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  pending: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  active: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  expired: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  cancelled: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400',
};

export default function ContractsPage() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center p-4 sm:p-6 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading...</div>}>
      <ContractsPageInner />
    </Suspense>
  );
}

const CONTRACTS_QUERY = ['tenant', 'contracts'] as const;
const CONTRACT_CONTACTS_QUERY = ['tenant', 'contacts', 'for-contracts'] as const;

function ContractsPageInner() {
  const workspaceCurrency = useWorkspaceCurrency(); // summary amounts in the workspace currency, not a literal $
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const initialContactId = searchParams.get('contactId') || '';
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [contactFilter, setContactFilter] = useState(initialContactId);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({ contactId: initialContactId, title: '', contractType: 'service', startDate: '', endDate: '', totalValue: '', terms: '', notes: '' });

  // #1328: reads via TanStack Query (were raw fetch + useEffect).
  const { data: contractsData, isLoading: loading, error: contractsError, refetch: refetchContracts } = useApiQuery<{ contracts?: Contract[] }>(
    CONTRACTS_QUERY,
    '/api/tenant/contracts',
  );
  const contracts: Contract[] = useMemo(() => contractsData?.contracts ?? [], [contractsData]);
  // #2872: both toasts fired from the render body, so a read that fails once re-announced itself
  // on every keystroke. A stale state sustains on screen with a live search box in front of it —
  // it needs an effect, the way the sibling pages already do it.
  useEffect(() => { if (contractsError) toast.error('Failed to load contracts'); }, [contractsError]);

  // #2872: create invalidates CONTRACTS_QUERY, so the error that reaches this page is usually a
  // refused *refresh* of rows that are still on screen. The bare flag cannot tell the two apart.
  const failed = Boolean(contractsError) && !contractsData;
  const stale = Boolean(contractsError) && Boolean(contractsData);
  const reason = contractsError?.message || 'no response from the server';

  const { data: contactsData, error: contactsError, refetch: refetchContacts } = useApiQuery<{ data?: Array<{ id: string; first_name?: string | null; last_name?: string | null; email?: string | null }> }>(
    CONTRACT_CONTACTS_QUERY,
    '/api/tenant/contacts',
  );
  const contacts: Contact[] = useMemo(() => contactOptionsFromEnvelope(contactsData), [contactsData]);
  useEffect(() => { if (contactsError) toast.error('Failed to load contacts'); }, [contactsError]);

  // The secondary read guard:panel-error-state cannot see: it feeds getContactName (every row's
  // Contact column falls back to '-') and the Contact filter (which then offers nobody).
  const contactsFailed = Boolean(contactsError) && !contactsData;
  const contactsStale = Boolean(contactsError) && Boolean(contactsData);
  const contactsReason = contactsError?.message || 'no response from the server';

  const createContract = useMutation({
    mutationFn: async () => {
      // #3408: canonical client throws on a refused create with the server's message.
      await fetchJsonOrThrow('/api/tenant/contracts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        // createContractSchema is snake_case like every other collection route,
        // while `form` is camelCase — posting the form directly sent nothing but
        // the title, and each dropped field silently took its schema default.
        body: JSON.stringify({
          title: form.title,
          contact_id: form.contactId || undefined,
          type: form.contractType,
          start_date: form.startDate || undefined,
          end_date: form.endDate || undefined,
          value: form.totalValue === '' ? undefined : Number(form.totalValue),
          terms: form.terms || undefined,
          description: form.notes || undefined,
        }),
      });
    },
    onSuccess: () => {
      toast.success('Contract created');
      setShowModal(false);
      setForm({ contactId: '', title: '', contractType: 'service', startDate: '', endDate: '', totalValue: '', terms: '', notes: '' });
      queryClient.invalidateQueries({ queryKey: CONTRACTS_QUERY });
    },
    // A rejected value and a server fault read the same here otherwise, so a
    // vocabulary mismatch between this form and the table just looked like
    // "the create button is flaky".
    onError: (err: Error) => toast.error(err.message || 'Failed to create contract'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createContract.mutate();
  };

  const getContactName = (contactId: string | null) => {
    if (!contactId) return '-';
    const c = contacts.find(c => c.id === contactId);
    return c ? `${c.firstName || ''} ${c.lastName || ''}`.trim() || c.email || '-' : '-';
  };

  const filtered = contracts.filter(c =>
    (c.title?.toLowerCase().includes(search.toLowerCase()) || getContactName(c.contactId).toLowerCase().includes(search.toLowerCase())) &&
    (!statusFilter || c.status === statusFilter) &&
    (!contactFilter || c.contactId === contactFilter)
  );

  const activeValue = filtered.filter(c => c.status === 'active').reduce((sum, c) => sum + (parseFloat(c.totalValue ?? '0') || 0), 0);

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      <PageHeader icon={FileText} title="Contracts" description="Manage contracts and agreements"
        actions={<>
          <button onClick={() => setShowModal(true)} className="flex items-center gap-2 px-3 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700 text-xs sm:text-sm shrink-0">
            <Plus className="w-4 h-4" /> <span className="hidden sm:inline">New Contract</span><span className="sm:hidden">New</span>
          </button>
        </>}
      />

      {/* Stats — every number here is computed from the list, so a failed read would report
          this tenant's live contract value as zero (#2829). Unread renders unavailable, not 0.
          #2872: the dash is for an unread list only — a refused refresh still has the rows, and
          printing — above rows we are also counting contradicts the page itself. */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {[
          { label: 'Total', value: failed ? '—' : contracts.length, color: '' },
          { label: 'Active', value: failed ? '—' : contracts.filter(c => c.status === 'active').length, color: 'text-green-600' },
          { label: 'Total Value', value: failed ? '—' : formatMoney(activeValue, workspaceCurrency), color: 'text-violet-600' },
        ].map(s => (
          <div key={s.label} className="admin-card p-3">
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className={cn('text-lg sm:text-xl font-bold', s.color)}>{s.value}</p>
          </div>
        ))}
      </div>

      {/* Expiring Soon */}
      {(() => {
        const now = new Date();
        const in30Days = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
        const expiring = filtered.filter(c =>
          c.status === 'active' && c.endDate && new Date(c.endDate) <= in30Days && new Date(c.endDate) >= now
        );
        if (expiring.length === 0) return null;
        return (
          <div className="flex items-center gap-3 p-3 rounded-xl border border-amber-200 dark:border-amber-500/20 bg-amber-50 dark:bg-amber-950/10">
            <Clock className="w-4 h-4 text-amber-500 shrink-0" />
            <p className="text-sm text-amber-700 dark:text-amber-400 flex-1">
              {expiring.length} contract{expiring.length > 1 ? 's' : ''} expiring within 30 days
            </p>
            <span className="text-xs text-amber-500 font-medium">{expiring.map(c => c.title).join(', ').slice(0, 80)}</span>
          </div>
        );
      })()}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input aria-label="Search contracts" type="text" placeholder="Search contracts..." value={search} onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-10 pr-4 py-2 border border-border rounded-lg bg-card text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" />
        </div>
        <div className="flex gap-2">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 border border-border rounded-lg bg-card text-xs sm:text-sm">
            <option value="">All Status</option>
            <option value="draft">Draft</option>
            <option value="pending">Pending</option>
            <option value="active">Active</option>
            <option value="expired">Expired</option>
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
        // than a missing list — an unread contacts list looks like contracts with no customer.
        <InlineErrorState
          message={`Failed to load contacts: ${contactsReason} — the Contact column reads “-” and the Contact filter has nobody to offer, which is not the same as these contracts having no contact.`}
          onRetry={refetchContacts}
        />
      ) : contactsStale ? (
        <InlineErrorState
          message={`Could not refresh the contacts, so the Contact column and filter are working from the last read: ${contactsReason}`}
          onRetry={refetchContacts}
        />
      ) : null}

      {/* Cards Grid */}
      {stale && (
        <InlineErrorState
          className="mb-1.5"
          message={`Could not refresh the contracts, so the cards below are the last read: ${reason}`}
          onRetry={refetchContracts}
        />
      )}
      {loading ? (
        <div className="flex items-center justify-center py-12 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading contracts...</div>
      ) : failed ? (
        <InlineErrorState message={`Failed to load contracts: ${reason}`} onRetry={refetchContracts} />
      ) : filtered.length === 0 ? (
        // #2872: rows exist but the search or filters hide them, so this is not the "none yet" state.
        contracts.length > 0 ? (
          <EmptyState type="search" title="No contract matches this search" description={`${contracts.length} ${contracts.length === 1 ? 'contract is' : 'contracts are'} hidden by your search or filters.`} actionLabel="Clear search" onAction={() => { setSearch(''); setStatusFilter(''); setContactFilter(''); }} />
        ) : (
          <EmptyState icon={FileText} title="No contracts found" description="Add a contract to track its value, dates and renewal." actionLabel="New contract" onAction={() => setShowModal(true)} />
        )
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filtered.map((contract) => (
            <Link key={contract.id} href={`/tenant/contracts/${contract.id}`} className="admin-card p-4 hover:border-violet-300 transition-all block">
              <div className="flex items-start justify-between mb-3">
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold text-sm truncate">{contract.title}</h3>
                  <p className="text-xs text-muted-foreground capitalize">{contract.contractType}</p>
                  <p className="flex items-center gap-1 text-xs text-muted-foreground mt-1"><User className="w-3 h-3 shrink-0" /> <span className="truncate">{getContactName(contract.contactId)}</span></p>
                </div>
                <span className={`px-2 py-1 text-[11px] rounded-full font-medium shrink-0 ml-2 ${statusColors[contract.status]}`}>{contract.status}</span>
              </div>
              <div className="flex items-center gap-3 text-xs text-muted-foreground mb-2">
                <span className="flex items-center gap-1"><Calendar className="w-3 h-3 shrink-0" /> {formatDate(contract.startDate)}</span>
                {contract.totalValue && <span className="flex items-center gap-1"><DollarSign className="w-3 h-3 shrink-0" /> {formatMoney(contract.totalValue, workspaceCurrency)}</span>}
              </div>
              {contract.endDate && <p className="text-xs text-muted-foreground">Expires: {formatDate(contract.endDate)}</p>}
            </Link>
          ))}
        </div>
      )}

      {/* Modal */}
      <Dialog open={showModal} onOpenChange={(open) => { if (!open) setShowModal(false); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto p-0 gap-0">
            <DialogHeader className="p-4 border-b">
              <DialogTitle className="text-base sm:text-lg">New Contract</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSubmit} className="p-4 space-y-4">
              <div>
                <label htmlFor="ctl-contact" className="block text-sm font-medium mb-1">Contact</label>
                {contactsFailed ? (
                  <InlineErrorState message={`Failed to load contacts, so there is nobody to pick from: ${contactsReason}. That is not the same as the tenant having no contacts saved.`} onRetry={refetchContacts} />
                ) : (
                  <>
                    {contactsStale && (
                      <InlineErrorState className="mb-1.5" message={`Could not refresh the contacts, so the names below are the last read: ${contactsReason}`} onRetry={refetchContacts} />
                    )}
                    <select id="ctl-contact" value={form.contactId} onChange={(e) => setForm({ ...form, contactId: e.target.value })}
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
                <label htmlFor="ctl-title" className="block text-sm font-medium mb-1">Title *</label>
                <input id="ctl-title" type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="ctl-type" className="block text-sm font-medium mb-1">Type</label>
                  <select id="ctl-type" value={form.contractType} onChange={(e) => setForm({ ...form, contractType: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm">
                    {CONTRACT_TYPES.map(t => <option key={t} value={t}>{CONTRACT_TYPE_LABELS[t]}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="ctl-total-value" className="block text-sm font-medium mb-1">Total Value</label>
                  <input id="ctl-total-value" type="number" step="0.01" value={form.totalValue} onChange={(e) => setForm({ ...form, totalValue: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="ctl-start-date" className="block text-sm font-medium mb-1">Start Date *</label>
                  <input id="ctl-start-date" type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} required
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
                <div>
                  <label htmlFor="ctl-end-date" className="block text-sm font-medium mb-1">End Date</label>
                  <input id="ctl-end-date" type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
                </div>
              </div>
              <div>
                <label htmlFor="ctl-terms" className="block text-sm font-medium mb-1">Terms</label>
                <textarea id="ctl-terms" value={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.value })} rows={3}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm" />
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
