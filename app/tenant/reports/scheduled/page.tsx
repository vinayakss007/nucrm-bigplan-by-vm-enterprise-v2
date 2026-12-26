/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { Clock, Plus, Play, Pause, Trash2, Mail, FileText } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { confirmThen } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const FREQUENCIES = [
  { id: 'hourly', label: 'Hourly' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
];

const REPORT_TYPES = [
  { id: 'contacts', label: 'Contacts Report' },
  { id: 'deals', label: 'Deals Report' },
  { id: 'leads', label: 'Leads Report' },
  { id: 'companies', label: 'Companies Report' },
  { id: 'tasks', label: 'Tasks Report' },
  { id: 'summary', label: 'Executive Summary' },
];

interface ScheduledReport {
  id: string;
  name: string;
  type: string;
  frequency: string;
  recipients?: string[];
  nextRunAt?: string | null;
  status: string;
}

const SCHEDULED_QUERY = ['tenant', 'reports', 'scheduled'] as const;

export default function ScheduledReportsPage() {
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);

  // #1328: list via TanStack Query (was raw fetch + useEffect).
  //
  // #2829: this page's failure channel was `if (error) toast.error('Failed to load')` sitting in
  // the RENDER BODY — a four-second toast that re-fired on every render, while the panel underneath
  // kept answering the refusal with "No scheduled reports / Create a schedule to automate report
  // delivery". A read that is permanently refused claimed the tenant had no schedules at all, to
  // someone who is here precisely to find out whether a report is due.
  const { data, isLoading: loading, error, refetch } = useApiQuery<{ data?: ScheduledReport[] }>(
    SCHEDULED_QUERY,
    '/api/tenant/reports/scheduled',
  );
  const reports: ScheduledReport[] = data?.data ?? [];
  // #2872: pause, delete and create each call `load()` on success, and `load()` invalidates
  // SCHEDULED_QUERY — the same key this read is cached under — so a refused refresh is the ordinary
  // state right after the operator acted, and TanStack keeps `data` clean through it. Keying the
  // branch off `error` alone ate the whole list and left only "Failed to load", which for a schedule
  // the operator just paused is the worse outcome: the screen cannot say what its status is now.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const load = () => queryClient.invalidateQueries({ queryKey: SCHEDULED_QUERY });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, newStatus }: { id: string; newStatus: string }) => {
      await fetchJsonOrThrow('/api/tenant/reports/scheduled', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status: newStatus }),
      });
      return newStatus;
    },
    onSuccess: (newStatus) => { toast.success(newStatus === 'active' ? 'Report activated' : 'Report paused'); load(); },
    onError: (e: Error) => toast.error(e.message || 'Failed'),
  });
  const toggleStatus = (id: string, current: string) => {
    toggleMutation.mutate({ id, newStatus: current === 'active' ? 'paused' : 'active' });
  };

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow('/api/tenant/reports/scheduled', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
    },
    onSuccess: () => { toast.success('Deleted'); load(); },
    onError: (e: Error) => toast.error(e.message || 'Failed'),
  });
  const deleteReport = async (id: string) => {
    const report = reports.find(r => r.id === id);
    await confirmThen(`Delete scheduled report "${report?.name || 'this report'}"?`, async () => {
      deleteMutation.mutate(id);
    });
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold flex items-center gap-2"><Clock className="w-5 h-5" />Scheduled Reports</h1>
          <p className="text-sm text-muted-foreground">Automate report delivery via email</p>
        </div>
        <button onClick={() => setShowCreate(true)}
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium transition-colors">
          <Plus className="w-3.5 h-3.5" />New Schedule
        </button>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the schedules below are the last read: ${reason}. A schedule you just paused or deleted may still be listed here.`}
          onRetry={refetch}
        />
      )}
      {loading ? (
        <div className="space-y-2">
          {[1, 2, 3].map(i => <div key={i} className="h-16 bg-card border border-border rounded-xl animate-pulse" />)}
        </div>
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load scheduled reports: ${reason}`}
          onRetry={refetch}
        />
      ) : reports.length === 0 ? (
        <div className="admin-card flex flex-col items-center justify-center py-16">
          <Clock className="w-12 h-12 text-muted-foreground/30 mb-4" />
          <p className="font-semibold mb-1">No scheduled reports</p>
          <p className="text-sm text-muted-foreground">Create a schedule to automate report delivery</p>
        </div>
      ) : (
        <div className="space-y-2">
          {reports.map(r => (
            <div key={r.id} className="admin-card p-4 flex items-center justify-between">
              <div className="flex items-center gap-4">
                <div className={cn('w-10 h-10 rounded-xl flex items-center justify-center',
                  r.status === 'active' ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600' : 'bg-muted text-muted-foreground')}>
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-sm font-semibold">{r.name}</p>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground mt-0.5">
                    <span className="capitalize">{r.type}</span>
                    <span>·</span>
                    <span className="capitalize">{r.frequency}</span>
                    <span>·</span>
                    <span className="flex items-center gap-1"><Mail className="w-3 h-3" />{(r.recipients || []).length} recipient(s)</span>
                    {r.nextRunAt && <span>· Next: {formatDate(r.nextRunAt)}</span>}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <span className={cn('px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize mr-2',
                  r.status === 'active' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400' :
                  r.status === 'paused' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400' :
                  'bg-red-100 text-red-600')}>
                  {r.status}
                </span>
                <button onClick={() => toggleStatus(r.id, r.status)}
                  className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground transition-colors">
                  {r.status === 'active' ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <button onClick={() => deleteReport(r.id)} aria-label="Delete scheduled report"
                  className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent hover:border-red-200 hover:bg-red-50 dark:hover:bg-red-950/20 text-muted-foreground hover:text-red-600 transition-colors ml-2">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {showCreate && <CreateScheduledReport onClose={() => setShowCreate(false)} onCreated={() => { setShowCreate(false); load(); }} />}
    </div>
  );
}

function CreateScheduledReport({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ name: '', type: 'contacts', frequency: 'weekly', format: 'csv', recipients: '' });
  const [saving, setSaving] = useState(false);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) { toast.error('Name required'); return; }
    setSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/reports/scheduled', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          recipients: form.recipients.split(',').map(s => s.trim()).filter(Boolean),
        }),
      });
      toast.success('Schedule created'); onCreated();
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Failed'); }
    setSaving(false);
  };

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md p-0 gap-0">
        <DialogHeader className="p-5 border-b">
          <DialogTitle className="font-semibold">Schedule Report</DialogTitle>
        </DialogHeader>
        <form onSubmit={create} className="p-5 space-y-4">
          <div>
            <label htmlFor="rs-name" className="block text-xs font-medium text-muted-foreground mb-1">Name *</label>
            <input id="rs-name" required value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} className={inp} placeholder="e.g. Weekly Contacts Report" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="rs-report-type" className="block text-xs font-medium text-muted-foreground mb-1">Report Type</label>
              <select id="rs-report-type" value={form.type} onChange={e => setForm(p => ({ ...p, type: e.target.value }))} className={inp}>
                {REPORT_TYPES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="rs-frequency" className="block text-xs font-medium text-muted-foreground mb-1">Frequency</label>
              <select id="rs-frequency" value={form.frequency} onChange={e => setForm(p => ({ ...p, frequency: e.target.value }))} className={inp}>
                {FREQUENCIES.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="rs-format" className="block text-xs font-medium text-muted-foreground mb-1">Format</label>
            <select id="rs-format" value={form.format} onChange={e => setForm(p => ({ ...p, format: e.target.value }))} className={inp}>
              <option value="csv">CSV</option>
              <option value="pdf">PDF</option>
            </select>
          </div>
          <div>
            <label htmlFor="rs-recipients-comma-separated-emails" className="block text-xs font-medium text-muted-foreground mb-1">Recipients (comma-separated emails)</label>
            <input id="rs-recipients-comma-separated-emails" value={form.recipients} onChange={e => setForm(p => ({ ...p, recipients: e.target.value }))} className={inp} placeholder="you@company.com, team@company.com" />
          </div>
          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">
              {saving ? 'Creating...' : 'Create Schedule'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
