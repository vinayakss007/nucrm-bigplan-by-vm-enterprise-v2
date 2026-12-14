/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { isoToLocalInput, localInputToIso, formatDateTimeShort } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import InlineErrorState from '@/components/shared/inline-error-state';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';
import { Plus, Video, MapPin, Link as LinkIcon, Pencil, Trash2, XCircle, RefreshCw } from 'lucide-react';
import { ListSkeleton } from '@/components/shared/page-skeleton';

interface Meeting {
  id: string;
  title: string;
  description?: string;
  start_time?: string;
  end_time?: string;
  location?: string;
  meeting_url?: string;
  status: string;
  contact_id?: string;
  deal_id?: string;
  contact_name?: string;
  created_at: string;
}

interface ContactOption { id: string; first_name?: string | null; last_name?: string | null; email?: string | null }
interface DealOption { id: string; title?: string | null }

// API list responses vary across endpoints ({data} | {meetings} | []); normalize.
interface MeetingsResponse { data?: Meeting[]; meetings?: Meeting[] }

const MEETINGS_KEY = ['tenant', 'meetings'] as const;

const EMPTY_FORM = {
  title: '', description: '', start_time: '', end_time: '',
  location: '', meeting_url: '', contact_id: '', deal_id: '', status: 'scheduled',
};

const contactLabel = (c: ContactOption) =>
  [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || c.id;

export default function MeetingsPage() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ ...EMPTY_FORM });

  // #1328: TanStack Query replaces the raw fetch + useEffect + useState trio.
  const { data, isLoading, error, refetch } = useApiQuery<MeetingsResponse | Meeting[]>(
    MEETINGS_KEY,
    '/api/tenant/meetings',
  );
  const meetings: Meeting[] = Array.isArray(data) ? data : data?.data ?? data?.meetings ?? [];

  // Picker data: linking by UUID was the only option before (#4639).
  const contactsQuery = useApiQuery<{ data?: ContactOption[] }>(
    ['tenant', 'contacts', 'meeting-picker'],
    '/api/tenant/contacts?limit=200',
  );
  const dealsQuery = useApiQuery<{ data?: DealOption[] }>(
    ['tenant', 'deals', 'meeting-picker'],
    '/api/tenant/deals?limit=200',
  );
  const contacts = contactsQuery.data?.data ?? [];
  const deals = dealsQuery.data?.data ?? [];

  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setForm({ ...EMPTY_FORM });
  };

  const openEdit = (m: Meeting) => {
    setEditingId(m.id);
    setForm({
      title: m.title,
      description: m.description ?? '',
      start_time: isoToLocalInput(m.start_time),
      end_time: isoToLocalInput(m.end_time),
      location: m.location ?? '',
      meeting_url: m.meeting_url ?? '',
      contact_id: m.contact_id ?? '',
      deal_id: m.deal_id ?? '',
      status: m.status,
    });
    setShowForm(true);
  };

  const saveMeeting = useMutation({
    mutationFn: async () => {
      const body = JSON.stringify({
        title: form.title,
        description: form.description || undefined,
        // datetime-local values carry no timezone; the schema requires strict ISO.
        start_time: localInputToIso(form.start_time),
        end_time: localInputToIso(form.end_time),
        location: form.location || undefined,
        meeting_url: form.meeting_url || undefined,
        contact_id: form.contact_id || undefined,
        deal_id: form.deal_id || undefined,
        status: form.status,
      });
      if (editingId) {
        await fetchJsonOrThrow(`/api/tenant/meetings/${editingId}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body,
        });
      } else {
        await fetchJsonOrThrow('/api/tenant/meetings', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
        });
      }
    },
    onSuccess: () => {
      toast.success(editingId ? 'Meeting updated' : 'Meeting created');
      closeForm();
      queryClient.invalidateQueries({ queryKey: MEETINGS_KEY });
    },
    onError: (e: Error) => toast.error(e.message || 'Save failed'),
  });

  const setStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      await fetchJsonOrThrow(`/api/tenant/meetings/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
      });
    },
    onSuccess: () => {
      toast.success('Meeting updated');
      queryClient.invalidateQueries({ queryKey: MEETINGS_KEY });
    },
    onError: (e: Error) => toast.error(e.message || 'Update failed'),
  });

  const removeMeeting = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/meetings/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => {
      toast.success('Meeting deleted');
      queryClient.invalidateQueries({ queryKey: MEETINGS_KEY });
    },
    onError: (e: Error) => toast.error(e.message || 'Delete failed'),
  });

  // Pull the connected Google/Outlook calendar into NuCRM. The sync engine and
  // route already existed; nothing in the UI called them (#4638 remainder).
  const syncCalendar = useMutation({
    mutationFn: async () => {
      for (const provider of ['google', 'outlook'] as const) {
        const status = await fetchJsonOrThrow<{ connected?: boolean }>('/api/tenant/calendar-sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider, action: 'status' }),
        });
        if (status.connected) {
          return fetchJsonOrThrow('/api/tenant/calendar-sync/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider }),
          });
        }
      }
      throw new Error('No Google or Outlook calendar is connected');
    },
    onSuccess: () => {
      toast.success('Calendar synced');
      queryClient.invalidateQueries({ queryKey: MEETINGS_KEY });
    },
    onError: (e: Error) => toast.error(e.message || 'Sync failed'),
  });

  const handleSave = () => {
    if (!form.title.trim()) { toast.error('Title required'); return; }
    if (!form.start_time) { toast.error('Start time required'); return; }
    saveMeeting.mutate();
  };

  const requestCancel = (m: Meeting) =>
    confirmThen('Cancel this meeting?', async () => {
      await setStatus.mutateAsync({ id: m.id, status: 'cancelled' });
    }, 'always', 'Cancel meeting');

  const requestDelete = (m: Meeting) =>
    confirmThen('Delete this meeting? This cannot be undone.', async () => {
      await removeMeeting.mutateAsync(m.id);
    });

  const statusBadge = (s: string) => {
    const colors: Record<string, string> = {
      scheduled: 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300',
      completed: 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300',
      cancelled: 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300',
    };
    return <span className={`px-2 py-0.5 rounded text-xs font-medium ${colors[s] || 'bg-muted text-muted-foreground'}`}>{s}</span>;
  };

  if (isLoading) return <div className="p-6"><ListSkeleton /></div>;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Meetings</h1>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => syncCalendar.mutate()} disabled={syncCalendar.isPending}>
            <RefreshCw className={syncCalendar.isPending ? 'w-4 h-4 mr-2 animate-spin' : 'w-4 h-4 mr-2'} />
            {syncCalendar.isPending ? 'Syncing…' : 'Sync calendar'}
          </Button>
          <Button onClick={() => { if (showForm) closeForm(); else { setForm({ ...EMPTY_FORM }); setEditingId(null); setShowForm(true); } }}>
            <Plus className="w-4 h-4 mr-2" />{showForm ? 'Close' : 'New Meeting'}
          </Button>
        </div>
      </div>

      {showForm && (
        <div className="border rounded-lg p-4 space-y-3 bg-card">
          <h2 className="font-semibold">{editingId ? 'Edit Meeting' : 'Create Meeting'}</h2>
          <input aria-label="Title *" className="w-full border rounded px-3 py-2 bg-background" placeholder="Title *" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
          <textarea aria-label="Description" className="w-full border rounded px-3 py-2 bg-background" placeholder="Description" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
          <div className="grid grid-cols-2 gap-3">
            <div><label htmlFor="meetings-start" className="text-xs text-muted-foreground">Start *</label><input id="meetings-start" type="datetime-local" className="w-full border rounded px-3 py-2 bg-background" value={form.start_time} onChange={e => setForm({ ...form, start_time: e.target.value })} /></div>
            <div><label htmlFor="meetings-end" className="text-xs text-muted-foreground">End</label><input id="meetings-end" type="datetime-local" className="w-full border rounded px-3 py-2 bg-background" value={form.end_time} onChange={e => setForm({ ...form, end_time: e.target.value })} /></div>
          </div>
          <input aria-label="Location" className="w-full border rounded px-3 py-2 bg-background" placeholder="Location" value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} />
          <input aria-label="Meeting URL" className="w-full border rounded px-3 py-2 bg-background" placeholder="Meeting URL" value={form.meeting_url} onChange={e => setForm({ ...form, meeting_url: e.target.value })} />
          <div className="grid grid-cols-2 gap-3">
            <select className="w-full border rounded px-3 py-2 bg-background" value={form.contact_id} onChange={e => setForm({ ...form, contact_id: e.target.value })}>
              <option value="">Contact (optional)</option>
              {contacts.map(c => <option key={c.id} value={c.id}>{contactLabel(c)}</option>)}
            </select>
            <select className="w-full border rounded px-3 py-2 bg-background" value={form.deal_id} onChange={e => setForm({ ...form, deal_id: e.target.value })}>
              <option value="">Deal (optional)</option>
              {deals.map(d => <option key={d.id} value={d.id}>{d.title || d.id}</option>)}
            </select>
          </div>
          {(contactsQuery.error || dealsQuery.error) && (
            <p className="text-xs text-amber-700 dark:text-amber-300" role="alert">
              Some picker options could not be loaded; you can still save the meeting.
            </p>
          )}
          <select className="border rounded px-3 py-2 bg-background" value={form.status} onChange={e => setForm({ ...form, status: e.target.value })}>
            <option value="scheduled">Scheduled</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <div className="flex gap-2">
            <Button onClick={handleSave} disabled={saveMeeting.isPending}>{saveMeeting.isPending ? 'Saving…' : editingId ? 'Save changes' : 'Create'}</Button>
            <Button variant="outline" onClick={closeForm}>Cancel</Button>
          </div>
        </div>
      )}

      {stale && (
        <InlineErrorState
          message={`Could not refresh the meetings, so the list below is the last read: ${reason}`}
          onRetry={refetch}
        />
      )}

      {failed ? (
        <InlineErrorState message={`Failed to load the meetings: ${reason}`} onRetry={refetch} />
      ) : meetings.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Video className="w-12 h-12 mx-auto mb-4 opacity-50" />
          <p>No meetings yet. Create your first meeting above.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {meetings.map(m => (
            <div key={m.id} className="border rounded-lg p-4 flex items-center justify-between gap-3 hover:bg-muted/50 transition-colors">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium">{m.title}</span>
                  {statusBadge(m.status)}
                  {m.contact_name && <span className="text-xs text-muted-foreground">{m.contact_name}</span>}
                </div>
                <div className="flex items-center gap-4 text-sm text-muted-foreground flex-wrap">
                  {m.start_time && <span>{formatDateTimeShort(m.start_time)}</span>}
                  {m.location && <span className="flex items-center gap-1"><MapPin className="w-3 h-3" />{m.location}</span>}
                  {m.meeting_url && <a href={m.meeting_url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-blue-600 hover:underline"><LinkIcon className="w-3 h-3" />Join</a>}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button variant="ghost" size="sm" aria-label={`Edit ${m.title}`} onClick={() => openEdit(m)}><Pencil className="w-4 h-4" /></Button>
                {m.status !== 'cancelled' && (
                  <Button variant="ghost" size="sm" aria-label={`Cancel ${m.title}`} onClick={() => { void requestCancel(m); }}>
                    <XCircle className="w-4 h-4" />
                  </Button>
                )}
                <Button variant="ghost" size="sm" aria-label={`Delete ${m.title}`} onClick={() => { void requestDelete(m); }}>
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
