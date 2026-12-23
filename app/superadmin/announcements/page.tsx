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
import { Megaphone, Plus, Trash2, Eye, EyeOff } from 'lucide-react';
import { cn, formatDate, localInputToIso } from '@/lib/utils';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';
import InlineErrorState from '@/components/shared/inline-error-state';

// Keys are the values chk_announcements_type accepts; anything else 500s on
// INSERT, so the select below offers exactly these four.
const TYPE_CFG: Record<string,{badge:string;border:string}> = {
  info:    { badge:'bg-blue-500/15 text-blue-400',    border:'border-blue-500/20' },
  warning: { badge:'bg-amber-500/15 text-amber-400',  border:'border-amber-500/20' },
  update:  { badge:'bg-violet-500/15 text-violet-400',border:'border-violet-500/20' },
  feature: { badge:'bg-emerald-500/15 text-emerald-400',border:'border-emerald-500/20' },
};

// The audiences the tenant read can actually resolve. 'plans' and 'users'
// need a selector that writes target_tenant_ids, which does not exist, so
// offering them only promised targeting that was never stored.
const TARGET_LABELS: [string, string][] = [
  ['all', 'Everyone'],
  ['tenants', 'All tenants'],
  ['super_admins', 'Super admins only'],
];

interface Announcement {
  id: string;
  title?: string | null;
  content?: string | null;
  type?: string | null;
  target?: string | null;
  is_active?: boolean | null;
  ends_at?: string | null;
}

export default function AnnouncementsPage() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm]     = useState({ title:'', content:'', type:'info', target:'all', is_active:true, ends_at:'' });
  const inp = "w-full px-3 py-2 rounded-lg border border-white/10 bg-white/5 text-sm text-white placeholder-white/20 focus:outline-none focus:border-violet-500";

  // #1328: TanStack Query replaces fetch + useEffect + useState.
  const queryKey = ['superadmin', 'announcements'] as const;
  const { data, isLoading, error: listError, refetch } = useApiQuery<{ data?: Announcement[] }>(queryKey, '/api/superadmin/announcements');
  const items: Announcement[] = data?.data ?? [];
  const loading = isLoading;
  // #2872: #2829 gave the empty arm an outage branch, and this page invalidates its own key after
  // publish, toggle and delete — the exact moment an operator checks whether the banner went out.
  // TanStack keeps `data` when that refresh fails, so the page showed the banners and said nothing:
  // an announcement that the failed read could not confirm is indistinguishable from one that did
  // not save, and the duplicate this page already warns about is the one a silent failure invites.
  const failed = Boolean(listError) && !data;
  const stale = Boolean(listError) && Boolean(data);
  const reason = listError?.message || 'no response from the server';

  const saveMutation = useMutation({
    mutationFn: async () => {
      // ends_at comes from datetime-local (no timezone); the schema wants
      // strict ISO or null — an empty string failed .datetime() outright.
      await fetchJsonOrThrow('/api/superadmin/announcements',{ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ ...form, ends_at: localInputToIso(form.ends_at) ?? null }) });
    },
    onSuccess: () => {
      toast.success('Announcement created');
      setShowForm(false);
      setForm({title:'',content:'',type:'info',target:'all',is_active:true,ends_at:''});
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (e: Error) => toast.error(e.message || 'Failed'),
  });
  const saving = saveMutation.isPending;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    saveMutation.mutate();
  };

  const toggleMutation = useMutation({
    mutationFn: async ({ id, is_active }: { id: string; is_active: boolean }) => {
      await fetchJsonOrThrow('/api/superadmin/announcements',{ method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({id,is_active}) });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    onError: (e: Error) => toast.error(e.message || 'Failed to update announcement'),
  });
  const toggle = (id: string, is_active: boolean) => toggleMutation.mutate({ id, is_active });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow('/api/superadmin/announcements',{ method:'DELETE', headers:{'Content-Type':'application/json'}, body:JSON.stringify({id}) });
    },
    onSuccess: () => { toast.success('Deleted'); queryClient.invalidateQueries({ queryKey }); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete announcement'),
  });

  const del = async (id: string) => {
    const announcement = items.find(a => a.id === id);
    await confirmThen(`Delete announcement "${announcement?.title || 'this announcement'}"?`, async () => {
      await deleteMutation.mutateAsync(id);
    });
  };

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-white flex items-center gap-2"><Megaphone className="w-5 h-5 text-violet-400"/>Platform Announcements</h1>
          <p className="text-xs text-white/30">Banners shown to tenants across the platform</p>
        </div>
        <button onClick={()=>setShowForm(s=>!s)} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold transition-colors">
          <Plus className="w-4 h-4"/>{showForm?'Cancel':'New Announcement'}
        </button>
      </div>

      {showForm && (
        <form onSubmit={save} className="rounded-xl border border-white/10 bg-white/[0.03] p-5 space-y-4">
          <p className="text-sm font-semibold text-white">New Announcement</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="col-span-2">
              <label htmlFor="ann-title" className="block text-xs font-medium text-white/50 mb-1">Title *</label>
              <input id="ann-title" value={form.title} onChange={e=>setForm(f=>({...f,title:e.target.value}))} required className={inp} placeholder="Scheduled maintenance window"/>
            </div>
            <div className="col-span-2">
              <label htmlFor="ann-message" className="block text-xs font-medium text-white/50 mb-1">Message</label>
              <textarea id="ann-message" value={form.content} onChange={e=>setForm(f=>({...f,content:e.target.value}))} rows={3} className={inp+' resize-none'} placeholder="Detailed message for your tenants..."/>
            </div>
            <div>
              <label htmlFor="ann-type" className="block text-xs font-medium text-white/50 mb-1">Type</label>
              <select id="ann-type" value={form.type} onChange={e=>setForm(f=>({...f,type:e.target.value}))} className={inp}>
                {Object.keys(TYPE_CFG).map(t=><option key={t} value={t} className="bg-slate-900 capitalize">{t}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="ann-target" className="block text-xs font-medium text-white/50 mb-1">Target</label>
              <select id="ann-target" value={form.target} onChange={e=>setForm(f=>({...f,target:e.target.value}))} className={inp}>
                {TARGET_LABELS.map(([t,label])=><option key={t} value={t} className="bg-slate-900">{label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="ann-expires-at-optional" className="block text-xs font-medium text-white/50 mb-1">Expires At (optional)</label>
              <input id="ann-expires-at-optional" type="datetime-local" value={form.ends_at} onChange={e=>setForm(f=>({...f,ends_at:e.target.value}))} className={inp}/>
            </div>
            <div className="flex items-center gap-2 mt-5">
              <input id="ann-active" type="checkbox" checked={form.is_active} onChange={e=>setForm(f=>({...f,is_active:e.target.checked}))} className="accent-violet-500 w-4 h-4"/>
              <label htmlFor="ann-active" className="text-xs text-white/60">Active immediately</label>
            </div>
          </div>
          <div className="flex gap-2 justify-end pt-2 border-t border-white/10">
            <button type="button" onClick={()=>setShowForm(false)} className="px-4 py-2 rounded-xl border border-white/10 text-xs text-white/50 hover:text-white">Cancel</button>
            <button type="submit" disabled={saving} className="px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold disabled:opacity-50">{saving?'Saving...':'Publish'}</button>
          </div>
        </form>
      )}

      {/* Announcements list */}
      {stale && (
        <InlineErrorState
          message={`Could not refresh the announcements, so what is below is the last read: ${reason}. A banner you just published, deactivated or deleted is not reflected here — check before sending a duplicate.`}
          onRetry={() => void refetch()}
        />
      )}
      {loading ? <p className="text-white/30 text-sm">Loading...</p>
      : !items.length ? (
        failed ? (
          // #2829: the announcement list is the record of what was already sent
          // out; "No announcements yet" over a failed read invites a duplicate.
          <InlineErrorState message="Could not load the announcements — this is a failed request, not an empty list." onRetry={() => void refetch()} />
        ) : (
        <div className="text-center py-12">
          <Megaphone className="w-10 h-10 text-white/10 mx-auto mb-3"/>
          <p className="text-white/30 text-sm">No announcements yet</p>
        </div>
        )
      ) : (
        <div className="space-y-3">
          {items.map(a => {
            const cfg = TYPE_CFG[a.type ?? 'info'] || TYPE_CFG['info'];
            if (!cfg) return null;
            return (
              <div key={a.id} className={cn('rounded-xl border p-4 transition-all', cfg.border, a.is_active?'bg-white/[0.03]':'bg-white/[0.01] opacity-60')}>
                <div className="flex items-start gap-3">
                  <span className={cn('text-[10px] font-bold px-2 py-0.5 rounded-full uppercase shrink-0 mt-0.5', cfg.badge)}>{a.type}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-white">{a.title}</p>
                    {a.content && <p className="text-xs text-white/50 mt-1">{a.content}</p>}
                    <div className="flex items-center gap-3 mt-1.5 text-[10px] text-white/25">
                      <span>Target: {a.target}</span>
                      {a.ends_at && <span>Expires: {formatDate(a.ends_at)}</span>}
                      <span>{a.is_active?'Active':'Inactive'}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button onClick={()=>toggle(a.id,!a.is_active)} title={a.is_active?'Deactivate':'Activate'}
                      className="p-1.5 rounded-lg hover:bg-white/10 text-white/30 hover:text-white transition-colors">
                      {a.is_active?<EyeOff className="w-3.5 h-3.5"/>:<Eye className="w-3.5 h-3.5"/>}
                    </button>
                    <button onClick={()=>del(a.id)} aria-label={`Delete announcement ${a.title}`} className="p-1.5 rounded-lg hover:bg-red-500/10 text-white/20 hover:text-red-400 transition-colors">
                      <Trash2 className="w-3.5 h-3.5"/>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
