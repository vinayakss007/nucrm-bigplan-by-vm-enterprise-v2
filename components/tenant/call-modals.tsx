/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
/**
 * Log / edit call dialogs (#4765 moved them out of `calls/page.tsx` to keep
 * that page under the 500-line ratchet when the transcript panel landed).
 */
import { useState, useRef, useCallback, useId } from 'react';
import { useFocusTrap, useFocusRestore, useEscapeKey } from '@/lib/a11y';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { PhoneIncoming, PhoneOutgoing, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import toast from 'react-hot-toast';
import { CallTranscriptPanel } from './call-transcript';

export interface CallLog {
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

export function EditCallModal({ call, onSaved, onClose, onRefresh }: { call: CallLog; onSaved: (c: CallLog) => void; onClose: () => void; onRefresh?: () => void }) {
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
          <button onClick={close} aria-label="Close edit call" className="w-7 h-7 rounded-lg hover:bg-accent flex items-center justify-center text-muted-foreground"><X className="w-4 h-4" /></button>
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
