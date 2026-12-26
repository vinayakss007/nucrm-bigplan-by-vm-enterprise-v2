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
import { Plus, Edit2, Trash2, X, Loader2, MessageSquare, Search, ShieldX } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';

interface CannedResponse {
  id: string;
  category: string;
  title: string;
  content: string;
  shortcut: string | null;
  createdAt: string;
}

const CATEGORIES = ['general', 'billing', 'technical', 'onboarding', 'sales', 'other'];

export default function CannedResponsesPage() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<CannedResponse | null>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [form, setForm] = useState({ category: 'general', title: '', content: '', shortcut: '' });
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // #1328: list via TanStack Query (was raw fetch + useEffect). category/search
  // are part of the key so each view refetches and caches independently.
  //
  // #2872: the failure had one channel, `if (error) toast.error(...)` in the render body —
  // a four-second toast, re-fired on every render, while "No canned responses / Create
  // templates to speed up ticket replies" stayed underneath it answering for the refusal.
  // These are the templates an agent inserts into a ticket answer (the `{{…}}` interpolation
  // in app/api/tenant/tickets/[id]/replies is written for them), so an unread tenant was
  // reported as one with nothing saved. And `reload()` invalidates the `['tenant',
  // 'canned-responses']` prefix from create, edit and delete alike, so the ordinary state right
  // after using the form is a kept `data` beside a refused revalidation — which one flag could
  // only ever report as the list being gone.
  const params = new URLSearchParams();
  if (categoryFilter) params.set('category', categoryFilter);
  if (search) params.set('search', search);
  const { data, isLoading: loading, error, refetch } = useApiQuery<{ data?: CannedResponse[] }>(
    ['tenant', 'canned-responses', { categoryFilter, search }],
    `/api/tenant/canned-responses?${params}`,
  );
  const responses: CannedResponse[] = data?.data ?? [];
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(
    ['tenant', 'me'],
    '/api/tenant/me',
  );
  const isAdmin = meData?.is_admin ?? false;
  // `categoryFilter`/`search` are in the key, so a filtered view that has never answered has
  // no `data` of its own and is `failed`, not somebody else's last read.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const reload = () => queryClient.invalidateQueries({ queryKey: ['tenant', 'canned-responses'] });

  const startEdit = (r: CannedResponse) => {
    setEditing(r);
    setForm({ category: r.category, title: r.title, content: r.content, shortcut: r.shortcut || '' });
    setShowForm(true);
  };

  const saveResponse = useMutation({
    mutationFn: async () => {
      const url = editing ? `/api/tenant/canned-responses/${editing.id}` : '/api/tenant/canned-responses';
      const method = editing ? 'PATCH' : 'POST';
      await fetchJsonOrThrow(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      return Boolean(editing);
    },
    onSuccess: (wasEditing) => {
      toast.success(wasEditing ? 'Updated' : 'Created');
      setShowForm(false); setEditing(null);
      setForm({ category: 'general', title: '', content: '', shortcut: '' });
      reload();
    },
    onError: (e: Error) => toast.error(e.message || 'Validation error'),
  });
  const saving = saveResponse.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    saveResponse.mutate();
  };

  const deleteResponse = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/canned-responses/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Deleted'); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete'),
  });

  const del = async (id: string) => {
    await confirmThen('Delete this canned response?', async () => {
      deleteResponse.mutate(id);
    });
  };

  if (meLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!isAdmin) return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only administrators can manage canned responses.</p>
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Canned Responses</h1>
          <p className="text-sm text-muted-foreground">Create reusable reply templates for your support team</p>
        </div>
        <button onClick={() => { setShowForm(true); setEditing(null); setForm({ category: 'general', title: '', content: '', shortcut: '' }); }}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
          <Plus className="w-4 h-4" />Add Response
        </button>
      </div>

      {/* Form */}
      {showForm && (
        <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">{editing ? 'Edit' : 'New'} Canned Response</h3>
            <button type="button" onClick={() => { setShowForm(false); setEditing(null); }} aria-label="Close canned response form"><X className="w-4 h-4 text-muted-foreground" /></button>
          </div>
          <form onSubmit={submit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="cr-category" className="block text-xs font-medium text-muted-foreground mb-1">Category</label>
                <select id="cr-category" value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} className={inp}>
                  {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="cr-shortcut-optional" className="block text-xs font-medium text-muted-foreground mb-1">Shortcut (optional)</label>
                <input id="cr-shortcut-optional" value={form.shortcut} onChange={e => setForm(f => ({ ...f, shortcut: e.target.value }))} className={inp} placeholder="/thanks" />
              </div>
            </div>
            <div>
              <label htmlFor="cr-title" className="block text-xs font-medium text-muted-foreground mb-1">Title *</label>
              <input id="cr-title" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} required className={inp} placeholder="Thank you reply" />
            </div>
            <div>
              <label htmlFor="cr-content" className="block text-xs font-medium text-muted-foreground mb-1">Content *</label>
              <textarea id="cr-content" value={form.content} onChange={e => setForm(f => ({ ...f, content: e.target.value }))} required rows={4} className={inp} placeholder="Hi {{name}}, thank you for contacting us..." />
            </div>
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => { setShowForm(false); setEditing(null); }} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
              <button type="submit" disabled={saving || !form.title || !form.content}
                className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{editing ? 'Update' : 'Create'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Filters */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search responses..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={e => setCategoryFilter(e.target.value)}
          className="px-3 py-2 rounded-lg text-sm border border-border bg-transparent focus:ring-2 focus:ring-violet-500"
        >
          <option value="">All categories</option>
          {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>

      {/* List */}
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the responses below are the last read: ${reason}. One you just created, edited or deleted is still shown the way it was.`}
          onRetry={refetch}
        />
      )}
      {loading ? (
        <div className="space-y-3">
          {[...Array(3)].map((_, i) => <div key={i} className="h-24 bg-muted rounded-2xl animate-pulse" />)}
        </div>
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load canned responses: ${reason}`}
          onRetry={refetch}
        />
      ) : responses.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <MessageSquare className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No canned responses</p>
          <p className="text-sm text-muted-foreground mt-1">Create templates to speed up ticket replies</p>
        </div>
      ) : (
        <div className="space-y-3">
          {responses.map(r => (
            <div key={r.id} className="rounded-2xl border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <p className="text-sm font-semibold">{r.title}</p>
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-muted text-muted-foreground">{r.category}</span>
                    {r.shortcut && (
                      <code className="text-[11px] font-mono bg-violet-100 dark:bg-violet-950/40 text-violet-700 px-1.5 py-0.5 rounded">{r.shortcut}</code>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground line-clamp-2">{r.content}</p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button type="button" onClick={() => startEdit(r)} aria-label="Edit canned response" className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg text-muted-foreground hover:text-violet-600 hover:bg-accent transition-colors">
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button type="button" onClick={() => del(r.id)} aria-label="Delete canned response" className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent text-muted-foreground hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition-colors ml-2">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
