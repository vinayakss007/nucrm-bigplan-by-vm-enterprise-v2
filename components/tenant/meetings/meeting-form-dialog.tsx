/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * #4707: one meeting editor.
 *
 * Meetings could be created and edited from two places with two different
 * forms: the Meetings page (inline panel, full field set) and the Calendar
 * (its own modal, a subset). The same concept therefore had two homes with
 * different behaviour. This dialog is the single editor both pages mount;
 * each page keeps its own context (list vs month view) but the fields,
 * validation and write path live here once.
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { isoToLocalInput, localInputToIso } from '@/lib/utils';
import { meetingFormSchema, validateForm } from '@/lib/validation/forms';

export type MeetingFormContact = {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
};

export type MeetingFormDeal = { id: string; title?: string | null };

/** Stored meeting fields, as the API returns them (ISO instants). */
export type MeetingFormInitial = {
  id?: string;
  title?: string | null;
  description?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  location?: string | null;
  meeting_url?: string | null;
  contact_id?: string | null;
  deal_id?: string | null;
  status?: string | null;
};

const contactLabel = (c: MeetingFormContact) =>
  [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || c.id;

const INPUT = 'w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500';

export function MeetingFormDialog({
  initial, contacts, deals = [], onSaved, onClose,
}: {
  initial?: MeetingFormInitial;
  contacts: MeetingFormContact[];
  deals?: MeetingFormDeal[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const editingId = initial?.id;
  const [form, setForm] = useState(() => ({
    title: initial?.title ?? '',
    description: initial?.description ?? '',
    start_time: isoToLocalInput(initial?.start_time),
    end_time: isoToLocalInput(initial?.end_time),
    location: initial?.location ?? '',
    meeting_url: initial?.meeting_url ?? '',
    contact_id: initial?.contact_id ?? '',
    deal_id: initial?.deal_id ?? '',
    status: initial?.status ?? 'scheduled',
  }));
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const saveMutation = useMutation({
    mutationFn: async () => {
      const url = editingId ? `/api/tenant/meetings/${editingId}` : '/api/tenant/meetings';
      const method = editingId ? 'PATCH' : 'POST';
      await fetchJsonOrThrow(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: form.title,
          description: form.description || undefined,
          // datetime-local values carry no timezone; the API schema requires ISO.
          start_time: localInputToIso(form.start_time),
          end_time: localInputToIso(form.end_time),
          location: form.location || undefined,
          meeting_url: form.meeting_url || undefined,
          contact_id: form.contact_id || undefined,
          deal_id: form.deal_id || undefined,
          status: form.status,
        }),
      });
    },
    onSuccess: () => {
      toast.success(editingId ? 'Meeting updated' : 'Meeting scheduled');
      onSaved();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to save the meeting'),
  });

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateForm(meetingFormSchema, {
      title: form.title,
      start_time: form.start_time,
      end_time: form.end_time,
      contact_id: form.contact_id,
    });
    if (!validation.success) {
      const firstError =
        validation.errors._form ||
        Object.values(validation.errors)[0] ||
        'Please check the form and try again.';
      toast.error(firstError);
      return;
    }
    saveMutation.mutate();
  };

  const saving = saveMutation.isPending;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md p-0 gap-0">
        <DialogHeader className="p-5 border-b">
          <DialogTitle className="font-semibold">{editingId ? 'Edit Meeting' : 'Create Meeting'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          <div>
            <label htmlFor="meeting-title" className="block text-xs font-medium text-muted-foreground mb-1">Title *</label>
            <input id="meeting-title" required value={form.title} onChange={(e) => set('title', e.target.value)} className={INPUT} placeholder="Discovery call, Demo..." />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="meeting-start" className="block text-xs font-medium text-muted-foreground mb-1">Start *</label>
              <input id="meeting-start" required type="datetime-local" value={form.start_time} onChange={(e) => set('start_time', e.target.value)} className={INPUT} />
            </div>
            <div>
              <label htmlFor="meeting-end" className="block text-xs font-medium text-muted-foreground mb-1">End</label>
              <input id="meeting-end" type="datetime-local" value={form.end_time} onChange={(e) => set('end_time', e.target.value)} className={INPUT} />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="meeting-contact" className="block text-xs font-medium text-muted-foreground mb-1">Contact</label>
              <select id="meeting-contact" value={form.contact_id} onChange={(e) => set('contact_id', e.target.value)} className={INPUT}>
                <option value="">No contact</option>
                {contacts.map((c) => <option key={c.id} value={c.id}>{contactLabel(c)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="meeting-deal" className="block text-xs font-medium text-muted-foreground mb-1">Deal</label>
              <select id="meeting-deal" value={form.deal_id} onChange={(e) => set('deal_id', e.target.value)} className={INPUT}>
                <option value="">No deal</option>
                {deals.map((d) => <option key={d.id} value={d.id}>{d.title || d.id}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="meeting-status" className="block text-xs font-medium text-muted-foreground mb-1">Status</label>
            <select id="meeting-status" value={form.status} onChange={(e) => set('status', e.target.value)} className={INPUT}>
              <option value="scheduled">Scheduled</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
          <div>
            <label htmlFor="meeting-location" className="block text-xs font-medium text-muted-foreground mb-1">Location</label>
            <input id="meeting-location" value={form.location} onChange={(e) => set('location', e.target.value)} className={INPUT} placeholder="Office, Room 3B..." />
          </div>
          <div>
            <label htmlFor="meeting-url" className="block text-xs font-medium text-muted-foreground mb-1">Meeting URL</label>
            <input id="meeting-url" value={form.meeting_url} onChange={(e) => set('meeting_url', e.target.value)} className={INPUT} placeholder="https://meet.google.com/..." />
          </div>
          <div>
            <label htmlFor="meeting-description" className="block text-xs font-medium text-muted-foreground mb-1">Description</label>
            <textarea id="meeting-description" value={form.description} onChange={(e) => set('description', e.target.value)} className={INPUT} rows={2} placeholder="Meeting agenda..." />
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">
              {saving ? 'Saving...' : editingId ? 'Save changes' : 'Create'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
