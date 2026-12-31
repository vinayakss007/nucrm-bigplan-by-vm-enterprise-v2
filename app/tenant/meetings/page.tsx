/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/shared/empty-state';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { formatDateTimeShort } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import InlineErrorState from '@/components/shared/inline-error-state';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';
import { Plus, Video, MapPin, Link as LinkIcon, Pencil, Trash2, XCircle, RefreshCw } from 'lucide-react';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import { MeetingFormDialog } from '@/components/tenant/meetings/meeting-form-dialog';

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
interface MeetingsResponse { data?: Meeting[] }

const MEETINGS_KEY = ['tenant', 'meetings'] as const;

export default function MeetingsPage() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState<Meeting | null>(null);

  // #1328: TanStack Query replaces the raw fetch + useEffect + useState trio.
  const { data, isLoading, error, refetch } = useApiQuery<MeetingsResponse | Meeting[]>(
    MEETINGS_KEY,
    '/api/tenant/meetings',
  );
  const meetings: Meeting[] = Array.isArray(data) ? data : data?.data ?? [];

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
    setEditingMeeting(null);
  };

  const openEdit = (m: Meeting) => {
    setEditingMeeting(m);
    setShowForm(true);
  };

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
      <PageHeader icon={Video} title="Meetings"
        actions={<>
          <Button variant="outline" onClick={() => syncCalendar.mutate()} disabled={syncCalendar.isPending}>
            <RefreshCw className={syncCalendar.isPending ? 'w-4 h-4 mr-2 animate-spin' : 'w-4 h-4 mr-2'} />
            {syncCalendar.isPending ? 'Syncing…' : 'Sync calendar'}
          </Button>
          <Button onClick={() => { if (showForm) closeForm(); else { setEditingMeeting(null); setShowForm(true); } }}>
            <Plus className="w-4 h-4 mr-2" />{showForm ? 'Close' : 'New Meeting'}
          </Button>
        </>}
      />

      {showForm && (
        <MeetingFormDialog
          key={editingMeeting?.id ?? 'new'}
          contacts={contacts}
          deals={deals}
          initial={editingMeeting ?? undefined}
          onSaved={() => { closeForm(); queryClient.invalidateQueries({ queryKey: MEETINGS_KEY }); }}
          onClose={closeForm}
        />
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
        <EmptyState icon={Video} title="No meetings yet. Create your first meeting above." description="Or sync your calendar to bring existing meetings in." actionLabel="New meeting" onAction={() => { setEditingMeeting(null); setShowForm(true); }} />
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
