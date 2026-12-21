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
import InlineErrorState from '@/components/shared/inline-error-state';
import { MessageSquare, CheckCircle, ChevronDown, Search } from 'lucide-react';
import { cn, formatRelativeTime } from '@/lib/utils';
import toast from 'react-hot-toast';

const PRI_CFG: Record<string,string> = { critical:'text-red-400 bg-red-500/15', high:'text-amber-400 bg-amber-500/15', normal:'text-blue-400 bg-blue-500/15', low:'text-white/40 bg-white/5' };
const STATUS_CFG: Record<string,string> = { open:'text-amber-400 bg-amber-500/15', in_progress:'text-blue-400 bg-blue-500/15', resolved:'text-emerald-400 bg-emerald-500/15', closed:'text-white/30 bg-white/5' };

interface Ticket { id: string; subject?: string; message?: string; status?: string; priority?: string; tenant_name?: string; user_name?: string; user_email?: string; admin_reply?: string; created_at?: string }
interface TicketData { tickets?: Ticket[]; counts?: Record<string, number> }

export default function TicketsPage() {
  const queryClient = useQueryClient();
  const [status, setStatus]   = useState('open');
  const [search, setSearch]   = useState('');
  const [expanded, setExpanded] = useState<string|null>(null);
  const [replies, setReplies] = useState<Record<string, string>>({});

  // #1328: TanStack Query replaces fetch + useEffect + useState.
  // #1089: surface load errors instead of silently swallowing them.
  //
  // #2829: "surface" had stopped at a toast. The list branch below answers an
  // unread request with a green tick and "No tickets found" — an all-clear that
  // no tenant is waiting on support — and the counts row reads Open 0 /
  // In Progress 0 / Resolved 0 / Critical 0 off `data?.counts ?? {}`, which is
  // the same claim in four places. The banner replaces the tick; the counts
  // refuse to render a number the read never gave.
  //
  // #2872: that fix branched on the bare `error` flag, so it cannot tell an outage from a refused
  // refresh. Both mutations below invalidate this query — the moment an agent is checking whether
  // their reply landed — and TanStack hands the failed refetch back *with* `data`. In that state
  // the page threw the queue away to print a banner about nothing, and dashed four counts it had
  // just read. So the flag is split: the outage keeps the banner and the dashes, the stale read
  // keeps the rows, keeps the numbers, and says which half is missing.
  const queryKey = ['superadmin', 'tickets', status] as const;
  const { data, isLoading, error, refetch } = useApiQuery<TicketData>(
    queryKey,
    '/api/superadmin/tickets' + (status ? `?status=${status}` : ''),
    { retry: false },
  );
  const loading = isLoading;
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';
  // The list is filtered by status server-side, so the scope names the status that was asked for.
  const scope = status ? `${status.replace('_', ' ')} tickets` : 'support tickets';

  const updateMutation = useMutation({
    mutationFn: async ({ id, updates }: { id: string; updates: Record<string, unknown> }) => {
      await fetchJsonOrThrow('/api/superadmin/tickets',{ method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({id,...updates}) });
    },
    onSuccess: () => { toast.success('Updated'); queryClient.invalidateQueries({ queryKey }); },
    onError: (e: Error) => toast.error(e.message || 'Update failed'),
  });
  const update = (id: string, updates: Record<string, unknown>) => updateMutation.mutate({ id, updates });

  const replyMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow('/api/superadmin/tickets',{ method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({id,status:'in_progress',admin_reply:replies[id] ?? ''}) });
    },
    onSuccess: (_data, id) => {
      toast.success('Reply sent');
      setReplies(prev => { const next = { ...prev }; delete next[id]; return next; });
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to send reply'),
  });
  const replying = replyMutation.isPending ? (replyMutation.variables ?? null) : null;

  const sendReply = (id: string) => {
    if (!(replies[id] ?? '').trim()) return;
    replyMutation.mutate(id);
  };

  const c = data?.counts ?? {};
  const tickets = (data?.tickets ?? []).filter((t) => !search || t.subject?.toLowerCase()?.includes(search.toLowerCase()) || t.tenant_name?.toLowerCase()?.includes(search.toLowerCase()));

  return (
    <div className="space-y-5 max-w-5xl">
      <div>
        <h1 className="text-lg font-bold text-white flex items-center gap-2"><MessageSquare className="w-5 h-5 text-violet-400"/>Support Tickets</h1>
        <p className="text-xs text-white/30">Help requests from your tenants</p>
      </div>

      {/* Counts */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {[{label:'Open',v:failed?'—':c.open??0,color:'text-amber-400'},{label:'In Progress',v:failed?'—':c.in_progress??0,color:'text-blue-400'},{label:'Resolved',v:failed?'—':c.resolved??0,color:'text-emerald-400'},{label:'Critical',v:failed?'—':c.critical??0,color:'text-red-400'}].map(m=>(
          <div key={m.label} className="rounded-xl border border-white/10 bg-white/5 p-3">
            <p className="text-xs text-white/40">{m.label}</p>
            <p className={cn('text-xl font-bold mt-0.5',m.color)}>{m.v}</p>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="flex gap-3 flex-wrap">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-white/30"/>
          <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search tickets..."
            className="w-full pl-9 pr-4 py-2 rounded-xl border border-white/10 bg-white/5 text-sm text-white placeholder-white/20 focus:outline-none focus:border-violet-500"/>
        </div>
        <div className="flex rounded-xl border border-white/10 overflow-hidden">
          {['open','in_progress','resolved',''].map((s,i)=>(
            <button key={i} onClick={()=>setStatus(s)}
              className={cn('px-3 py-2 text-xs font-medium transition-colors capitalize',status===s?'bg-white/10 text-white':'text-white/40 hover:text-white')}>
              {s||'All'}
            </button>
          ))}
        </div>
      </div>

      {/* Tickets */}
      <div className="space-y-3">
        {stale && (
          <InlineErrorState
            message={`Could not refresh the ${scope}, so the list below is the last read: ${reason}. A ticket you just replied to or moved will not have changed here.`}
            onRetry={refetch}
          />
        )}
        {loading ? <p className="text-white/30 text-sm">Loading...</p>
        : tickets.length > 0 ? tickets.map((t) => {
          const isOpen = expanded===t.id;
          return (
            <div key={t.id} className="rounded-xl border border-white/10 bg-white/[0.02] overflow-hidden">
              <div role="button" tabIndex={0} aria-expanded={isOpen} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpanded(isOpen?null:t.id); } }} className="flex items-start gap-3 px-5 py-4 cursor-pointer" onClick={()=>setExpanded(isOpen?null:t.id)}>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    {t.priority && <span className={cn('text-[10px] font-bold px-1.5 py-0.5 rounded-full capitalize',PRI_CFG[t.priority]||PRI_CFG['normal'])}>{t.priority}</span>}
                    <span className={cn('text-[10px] font-bold px-1.5 py-0.5 rounded-full capitalize',STATUS_CFG[t.status ?? 'open']||STATUS_CFG['open'])}>{t.status?.replace('_',' ')}</span>
                    {t.tenant_name && <span className="text-[10px] text-white/30">{t.tenant_name}</span>}
                  </div>
                  <p className="text-sm font-medium text-white">{t.subject||'No subject'}</p>
                  <p className="text-xs text-white/40 mt-0.5">{t.user_name||t.user_email} · {formatRelativeTime(t.created_at)}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <select value={t.status} onChange={e=>{e.stopPropagation();update(t.id,{status:e.target.value});}}
                    onClick={e=>e.stopPropagation()}
                    className="text-xs px-2 py-1 rounded-lg border border-white/10 bg-white/5 text-white/50 focus:outline-none">
                    {['open','in_progress','resolved','closed'].map(s=><option key={s} value={s} className="bg-slate-900 capitalize">{s.replace('_',' ')}</option>)}
                  </select>
                  <ChevronDown className={cn('w-4 h-4 text-white/20 transition-transform',isOpen&&'rotate-180')}/>
                </div>
              </div>
              {isOpen && (
                <div className="border-t border-white/5 px-5 py-4 space-y-3">
                  {t.message && (
                    <div className="p-3 bg-white/5 rounded-lg">
                      <p className="text-xs font-semibold text-white/40 mb-1">Message</p>
                      <p className="text-sm text-white/70 whitespace-pre-wrap">{t.message}</p>
                    </div>
                  )}
                  {t.admin_reply && (
                    <div className="p-3 bg-violet-500/10 rounded-lg border border-violet-500/20">
                      <p className="text-xs font-semibold text-violet-400 mb-1">Your Reply</p>
                      <p className="text-sm text-white/70 whitespace-pre-wrap">{t.admin_reply}</p>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <textarea value={replies[t.id] ?? ''} onChange={e=>setReplies(prev=>({ ...prev, [t.id]: e.target.value }))}
                      placeholder="Reply to this ticket..." rows={2}
                      className="flex-1 px-3 py-2 rounded-lg border border-white/10 bg-white/5 text-sm text-white placeholder-white/20 focus:outline-none focus:border-violet-500 resize-none"/>
                    <button onClick={()=>sendReply(t.id)} disabled={!(replies[t.id] ?? '').trim()||replying===t.id}
                      className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors self-end">
                      {replying===t.id?'Sending...':'Reply'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })
        : failed ? (
          <InlineErrorState
            message={`Failed to load the ${scope}: ${reason}`}
            onRetry={refetch}
          />
        ) : (
          <div className="text-center py-12 rounded-xl border border-white/10 bg-white/[0.02]">
            {search ? (
              // A search miss is not an empty queue: the rows may exist outside
              // the loaded page or simply not match. The green tick and
              // "No tickets found" were the same all-clear #2829 removed from
              // the unread branch.
              <>
                <Search className="w-10 h-10 text-white/20 mx-auto mb-3"/>
                <p className="text-white/40 text-sm">No tickets match “{search}”.</p>
                <p className="text-xs text-white/20 mt-1">This does not mean the queue is empty.</p>
                <button onClick={()=>setSearch('')} className="mt-3 text-xs text-violet-400 hover:underline">Clear search</button>
              </>
            ) : (
              <>
                <CheckCircle className="w-10 h-10 text-emerald-500/30 mx-auto mb-3"/>
                <p className="text-white/30 text-sm">No tickets found</p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
