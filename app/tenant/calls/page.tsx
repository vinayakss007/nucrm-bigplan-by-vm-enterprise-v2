/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useMemo, useRef, useCallback, useId } from 'react';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/shared/empty-state';
import { useFocusTrap, useFocusRestore, useEscapeKey } from '@/lib/a11y';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Phone, PhoneIncoming, PhoneOutgoing, Plus, Clock, Pencil, Trash2, Search, X } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import toast from 'react-hot-toast';
import { confirmThen } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import { CallTranscriptPanel } from '@/components/tenant/call-transcript';

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}
type CallContact = { id: string; firstName?: string; first_name?: string; lastName?: string; last_name?: string };

interface CallLog {
  id: string;
  direction: string;
  duration: number;
  notes: string | null;
  phoneNumber: string | null;
  recordedUrl?: string | null;
  metadata?: unknown;
  createdAt: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
}
const INPUT = 'w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500';

const CALLS_QUERY = ['tenant', 'calls'] as const;
const CALL_CONTACTS_QUERY = ['tenant', 'contacts', 'for-calls'] as const;

export default function CallsPage() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editingCall, setEditingCall] = useState<CallLog | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'all' | 'inbound' | 'outbound'>('all');

  // #1328: reads via TanStack Query (were raw fetch + useEffect).
  const { data: callsData, isLoading: loading, error: callsError, refetch: refetchCalls } = useApiQuery<{ data?: CallLog[] }>(
    CALLS_QUERY,
    '/api/tenant/calls?limit=100',
  );
  const calls: CallLog[] = useMemo(() => callsData?.data ?? [], [callsData]);

  // #2872: this read re-runs on every invalidate — `reloadCalls()` (:59) fires
  // after log / edit / delete, so "the write answered, the refresh did not" is
  // the routine case here, not an edge one. TanStack Query keeps `callsData`
  // through a refused refresh, so the bare `callsError` conflates two different
  // situations and the old body branch printed the outage card over rows that
  // were still on screen (and, once a search emptied them, claimed the calls
  // "failed to load" while they sat one row up). GET returns newest-first,
  // capped: app/api/tenant/calls/route.ts:106 (maxLimit 100) and :160-161.
  const callsFailed = Boolean(callsError) && !callsData; // a read that never answered
  const callsStale = Boolean(callsError) && Boolean(callsData); // a refused refresh, rows kept
  const callsReason = callsError?.message || 'no response from the server';

  const { data: contactsData, error: contactsError, refetch: refetchContacts } = useApiQuery<{ data?: CallContact[] }>(
    CALL_CONTACTS_QUERY,
    '/api/tenant/contacts?limit=200',
  );
  const contacts: CallContact[] = contactsData?.data ?? [];

  // Same split for the second read, keyed on `contactsData`: POST /api/tenant/calls
  // verifies the contact against the live table (app/api/tenant/calls/route.ts:51-62)
  // and echoes the created row (:78), so the picker only feeds the form — a refused
  // contacts refresh that keeps the list must not be reported as "there is no contact".
  const contactsFailed = Boolean(contactsError) && !contactsData;
  const contactsStale = Boolean(contactsError) && Boolean(contactsData);
  const contactsReason = contactsError?.message || 'no response from the server';

  const reloadCalls = () => queryClient.invalidateQueries({ queryKey: CALLS_QUERY });

  const filteredCalls = useMemo(() => {
    let result = calls;
    if (directionFilter !== 'all') {
      result = result.filter(c => c.direction === directionFilter);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter(c => {
        const contactName = `${c.firstName || ''} ${c.lastName || ''}`.trim().toLowerCase();
        const phone = (c.phoneNumber || '').toLowerCase();
        const notes = (c.notes || '').toLowerCase();
        return contactName.includes(q) || phone.includes(q) || notes.includes(q);
      });
    }
    return result;
  }, [calls, searchQuery, directionFilter]);

  const onCallLogged = () => {
    setShowForm(false);
    reloadCalls();
  };

  const onCallUpdated = () => {
    setEditingCall(null);
    reloadCalls();
  };

  const deleteCall = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/calls/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Call deleted'); reloadCalls(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete call'),
  });

  async function handleDelete(id: string) {
    await confirmThen('Delete this call log?', async () => {
      deleteCall.mutate(id);
    });
  }

  return (
    <div className="space-y-5 animate-fade-in">
      <PageHeader icon={Phone} title="Call Logs" description="Track inbound and outbound calls"
        actions={<>
          <button onClick={() => setShowForm(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium transition-colors">
            <Plus className="w-3.5 h-3.5" />Log Call
          </button>
        </>}
      />

      <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input aria-label="Search by contact name, phone number, or notes"
            type="text"
            placeholder="Search by contact name, phone number, or notes..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-violet-500"
          />
        </div>
        <select
          value={directionFilter}
          onChange={(e) => setDirectionFilter(e.target.value as 'all' | 'inbound' | 'outbound')}
          className="px-3 py-2 rounded-xl border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-violet-500"
        >
          <option value="all">All Directions</option>
          <option value="inbound">Inbound</option>
          <option value="outbound">Outbound</option>
        </select>
      </div>

      {/* Refused refresh with rows kept: the log below is the last read, and the
          three actions above it (Log Call POST, Edit PATCH, Delete DELETE) each
          re-read state server-side — PATCH runs a concurrency guard over the row
          (app/api/tenant/calls/[id]/route.ts:74-80) and DELETE refuses an
          already-tombstoned log (:124,:133), while POST verifies the contact
          against the live table (calls/route.ts:51-62) — so they stay enabled and
          this banner only names what they can cost. This page has no derived
          count, duration total or "showing N" line to dash. */}
      {callsStale && (
        <InlineErrorState
          message={`Could not refresh, so the call entries below are the last read: ${callsReason}. A call logged, edited or deleted since this was fetched is missing here, still shown, or shown with its old details — Log Call, Edit and Delete still act on the row you can see, so one someone else changed since the last read may reject your edit or delete.`}
          onRetry={() => void refetchCalls()}
        />
      )}

      <div className="admin-card overflow-hidden rounded-xl border border-border">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="border-b border-border bg-muted/30">
                <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground">
                  Direction
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground">
                  Contact
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground">
                  Duration
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground">
                  Notes
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-muted-foreground">
                  Date
                </th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-muted-foreground">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="border-b border-border">
                    <td className="px-4 py-3">
                      <div className="w-6 h-6 rounded bg-muted animate-pulse" />
                    </td>
                    <td className="px-4 py-3">
                      <div className="w-24 h-4 rounded bg-muted animate-pulse" />
                    </td>
                    <td className="px-4 py-3">
                      <div className="w-12 h-4 rounded bg-muted animate-pulse" />
                    </td>
                    <td className="px-4 py-3">
                      <div className="w-32 h-4 rounded bg-muted animate-pulse" />
                    </td>
                    <td className="px-4 py-3">
                      <div className="w-20 h-4 rounded bg-muted animate-pulse" />
                    </td>
                    <td className="px-4 py-3">
                      <div className="w-16 h-4 rounded bg-muted animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : callsFailed ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-12 text-center text-muted-foreground"
                  >
                    <InlineErrorState
                      message={`Failed to load calls: ${callsReason}`}
                      onRetry={refetchCalls}
                    />
                  </td>
                </tr>
              ) : filteredCalls.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-2"
                  >
                    {calls.length === 0
                      ? <EmptyState compact icon={Phone} title="No calls logged yet" description="Log inbound and outbound calls to keep a record on the contact." actionLabel="Log your first call" onAction={() => setShowForm(true)} />
                      : <EmptyState compact type="search" title="No calls match your search" description="Try a different name, number or note." actionLabel="Clear search" onAction={() => setSearchQuery('')} />}
                  </td>
                </tr>
              ) : (
                filteredCalls.map((call) => (
                  <tr
                    key={call.id}
                    className="border-b border-border hover:bg-accent/50 transition-colors cursor-pointer group"
                  >
                    <td className="px-4 py-3">
                      {call.direction === "inbound" ? (
                        <PhoneIncoming className="w-4 h-4 text-emerald-500" />
                      ) : (
                        <PhoneOutgoing className="w-4 h-4 text-blue-500" />
                      )}
                    </td>
                    <td className="px-4 py-3 font-medium">
                      {call.firstName || call.lastName
                        ? `${call.firstName || ""} ${call.lastName || ""}`.trim()
                        : "Unknown"}
                    </td>
                    <td className="px-4 py-3">
                      <span className="flex items-center gap-1 text-muted-foreground">
                        <Clock className="w-3 h-3" />
                        {formatDuration(call.duration || 0)}
                      </span>
                    </td>
                    <td className="px-4 py-3 max-w-[200px] truncate text-muted-foreground">
                      {call.notes || "-"}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground text-xs">
                      {formatDate(call.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                        <button
                          onClick={() => setEditingCall(call)}
                          className="p-1.5 rounded-lg hover:bg-violet-50 dark:hover:bg-violet-950/20 text-violet-600 transition-colors"
                          title="Edit"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDelete(call.id)}
                          className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent hover:border-red-200 hover:bg-red-50 dark:hover:bg-red-950/20 text-red-600 transition-colors ml-2"
                          title="Delete"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      {showForm && <LogCallModal contacts={contacts} contactsFailed={contactsFailed} contactsStale={contactsStale} contactsReason={contactsReason} onRetryContacts={() => void refetchContacts()} onSaved={onCallLogged} onClose={() => setShowForm(false)} />}
      {editingCall && <EditCallModal call={editingCall} onSaved={onCallUpdated} onClose={() => setEditingCall(null)} onRefresh={reloadCalls} />}
    </div>
  );
}

export function LogCallModal({ contacts, contactsFailed, contactsStale, contactsReason, onRetryContacts, onSaved, onClose }: { contacts: CallContact[]; contactsFailed: boolean; contactsStale: boolean; contactsReason: string; onRetryContacts?: () => void; onSaved: (c: CallLog) => void; onClose: () => void }) {
  const [form, setForm] = useState({
    contact_id: '',
    direction: 'outbound',
    duration: 0,
    notes: '',
    phone_number: '',
  });
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.contact_id) { toast.error('Contact is required'); return; }
    setSaving(true);
    try {
      const { data } = await fetchJsonOrThrow<{ data: CallLog }>('/api/tenant/calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      toast.success('Call logged');
      onSaved(data);
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Failed to log call'); }
    setSaving(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={close} />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="relative bg-card border border-border rounded-2xl shadow-2xl w-full max-w-md animate-scale-in">
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h2 id={titleId} className="font-semibold">Log Call</h2>
          <button onClick={close} aria-label="Close log call" className="min-h-11 min-w-11 rounded-lg hover:bg-accent flex items-center justify-center text-muted-foreground"><X className="w-4 h-4" /></button>
        </div>
        <form onSubmit={save} className="p-5 space-y-4">
          <div>
            <label htmlFor="log-call-contact" className="block text-xs font-medium text-muted-foreground mb-1">Contact *</label>
            <select id="log-call-contact" required value={form.contact_id} onChange={e => setForm(p => ({ ...p, contact_id: e.target.value }))} className={INPUT}>
              <option value="">Select contact</option>
              {contacts.map(c => <option key={c.id} value={c.id}>{c.firstName || c.first_name} {c.lastName || c.last_name}</option>)}
            </select>
            {/* #2872: three states. The old single branch asserted "there is no contact to
                log this call against" whenever `contactsError` was set — including while a
                kept contact list was still populating the picker below. */}
            {contactsFailed && (
              <InlineErrorState
                className="mt-2"
                message={`The contact list did not load (${contactsReason}), so there is no contact to log this call against.`}
                onRetry={onRetryContacts}
              />
            )}
            {contactsStale && (
              <InlineErrorState
                className="mt-2"
                message={`Could not refresh the contact list (${contactsReason}), so the contacts in the picker below are the last read: one added since then cannot be picked, and one deleted since then is still offered and the log will be refused on save.`}
                onRetry={onRetryContacts}
              />
            )}
          </div>
          <div>
            <span id="log-call-direction-label" className="block text-xs font-medium text-muted-foreground mb-1">Direction</span>
            <div className="flex gap-3" role="group" aria-labelledby="log-call-direction-label">
              {['outbound', 'inbound'].map(d => (
                <label key={d} className={cn('flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer text-sm capitalize transition-colors',
                  form.direction === d ? 'border-violet-500 bg-violet-50 dark:bg-violet-950/20' : 'border-border')}>
                  <input type="radio" name="direction" value={d} checked={form.direction === d} onChange={() => setForm(p => ({ ...p, direction: d }))} className="hidden" />
                  {d === 'inbound' ? <PhoneIncoming className="w-3.5 h-3.5" /> : <PhoneOutgoing className="w-3.5 h-3.5" />}
                  {d}
                </label>
              ))}
            </div>
          </div>
          <div>
            <label htmlFor="log-call-duration" className="block text-xs font-medium text-muted-foreground mb-1">Duration (seconds)</label>
            <input id="log-call-duration" type="number" min="0" value={form.duration} onChange={e => setForm(p => ({ ...p, duration: parseInt(e.target.value) || 0 }))} className={INPUT} />
          </div>
          <div>
            <label htmlFor="log-call-phone" className="block text-xs font-medium text-muted-foreground mb-1">Phone Number</label>
            <input id="log-call-phone" value={form.phone_number} onChange={e => setForm(p => ({ ...p, phone_number: e.target.value }))} className={INPUT} placeholder="+1 555-0123" />
          </div>
          <div>
            <label htmlFor="log-call-notes" className="block text-xs font-medium text-muted-foreground mb-1">Notes</label>
            <textarea id="log-call-notes" value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} className={INPUT} rows={3} placeholder="Call summary..." />
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={close} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">
              {saving ? 'Saving...' : 'Log Call'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function EditCallModal({ call, onSaved, onClose, onRefresh }: { call: CallLog; onSaved: (c: CallLog) => void; onClose: () => void; onRefresh?: () => void }) {
  const [form, setForm] = useState({
    direction: call.direction,
    duration: call.duration || 0,
    notes: call.notes || '',
    phone_number: call.phoneNumber || '',
  });
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const { data } = await fetchJsonOrThrow<{ data: CallLog }>(`/api/tenant/calls/${call.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: form.direction,
          duration: form.duration,
          notes: form.notes || null,
          phone_number: form.phone_number || null,
        }),
      });
      toast.success('Call updated');
      onSaved(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update call');
    }
    setSaving(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={close} />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="relative bg-card border border-border rounded-2xl shadow-2xl w-full max-w-md animate-scale-in">
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h2 id={titleId} className="font-semibold">Edit Call</h2>
          <button onClick={close} aria-label="Close edit call" className="min-h-11 min-w-11 rounded-lg hover:bg-accent flex items-center justify-center text-muted-foreground"><X className="w-4 h-4" /></button>
        </div>
        <form onSubmit={save} className="p-5 space-y-4">
          <div>
            <span id="edit-call-direction-label" className="block text-xs font-medium text-muted-foreground mb-1">Direction</span>
            <div className="flex gap-3" role="group" aria-labelledby="edit-call-direction-label">
              {['outbound', 'inbound'].map(d => (
                <label key={d} className={cn('flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer text-sm capitalize transition-colors',
                  form.direction === d ? 'border-violet-500 bg-violet-50 dark:bg-violet-950/20' : 'border-border')}>
                  <input type="radio" name="direction" value={d} checked={form.direction === d} onChange={() => setForm(p => ({ ...p, direction: d }))} className="hidden" />
                  {d === 'inbound' ? <PhoneIncoming className="w-3.5 h-3.5" /> : <PhoneOutgoing className="w-3.5 h-3.5" />}
                  {d}
                </label>
              ))}
            </div>
          </div>
          <div>
            <label htmlFor="edit-call-duration" className="block text-xs font-medium text-muted-foreground mb-1">Duration (seconds)</label>
            <input id="edit-call-duration" type="number" min="0" value={form.duration} onChange={e => setForm(p => ({ ...p, duration: parseInt(e.target.value) || 0 }))} className={INPUT} />
          </div>
          <div>
            <label htmlFor="edit-call-phone" className="block text-xs font-medium text-muted-foreground mb-1">Phone Number</label>
            <input id="edit-call-phone" value={form.phone_number} onChange={e => setForm(p => ({ ...p, phone_number: e.target.value }))} className={INPUT} placeholder="+1 555-0123" />
          </div>
          <div>
            <label htmlFor="edit-call-notes" className="block text-xs font-medium text-muted-foreground mb-1">Notes</label>
            <textarea id="edit-call-notes" value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} className={INPUT} rows={3} placeholder="Call summary..." />
          </div>
          <div className="rounded-xl border border-border p-3">
            <CallTranscriptPanel callId={call.id} recordedUrl={call.recordedUrl} metadata={call.metadata} onCompleted={onRefresh} />
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={close} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
