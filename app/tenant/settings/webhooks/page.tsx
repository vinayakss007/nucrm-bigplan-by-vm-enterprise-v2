/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { AdminOnlyNotice } from '@/components/tenant/settings/admin-only-notice';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Plus, Globe, Check, X, Trash2, Loader2, ChevronDown, CheckCircle, XCircle, Clock, Copy, Play, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { cn, formatRelativeTime } from '@/lib/utils';
import toast from 'react-hot-toast';
import { webhookFormSchema, validateForm } from '@/lib/validation/forms';
import { fetchJsonOrThrow, fetchJsonSafe } from '@/lib/fetch-json';
import { useSettingsIdentity } from '@/components/tenant/settings/settings-identity';
type TestDelivery = { status: string; statusCode: number | null; duration: number; errorMessage?: string | null };

const WEBHOOK_EVENT_GROUPS = [
  { label: 'Contacts', events: ['contact.created','contact.updated','contact.deleted','contact.restored'] },
  { label: 'Deals', events: ['deal.created','deal.updated','deal.stage_changed','deal.won','deal.lost','deal.deleted'] },
  { label: 'Tasks', events: ['task.created','task.completed','task.deleted'] },
  { label: 'Companies', events: ['company.created','company.updated','company.deleted'] },
  { label: 'Leads', events: ['lead.created','lead.updated','lead.deleted','lead.converted'] },
  { label: 'Tickets', events: ['ticket.created','ticket.resolved'] },
  { label: 'Finance', events: ['invoice.created','invoice.paid','product.created','product.updated','product.deleted'] },
  { label: 'Other', events: ['form.submitted','automation.triggered','module.installed','module.disabled'] },
];

interface Webhook {
  id: string;
  name: string;
  url: string;
  is_active: boolean;
  events: string[];
  delivered_count?: number;
  failed_count?: number;
}

interface Delivery {
  id: string;
  event: string;
  status: string;
  response_code?: number;
  created_at: string;
}

const WEBHOOKS_QUERY = ['tenant', 'webhooks'] as const;

export default function WebhooksPage() {
  const queryClient = useQueryClient();
  // #5021: create/edit/pause/test/delete are admin-only; hide them, don't 403 after the click. The list read is admin-only too (finder4 #7).
  const { isAdmin, ready: identityReady } = useSettingsIdentity();
  const canManage = !identityReady || isAdmin;
  const [showCreate, setShowCreate] = useState(false);
  const [showEdit, setShowEdit]   = useState(false);
  const [editingWebhook, setEditingWebhook] = useState<Webhook|null>(null);
  const [expanded, setExpanded]   = useState<string|null>(null);
  const [deliveries, setDeliveries] = useState<Record<string,Delivery[]>>({});
  const [deliveryErrors, setDeliveryErrors] = useState<Record<string,string>>({});
  const [form, setForm]           = useState({ name:'', url:'', events:[] as string[] });
  const [secretVisible, setSecretVisible] = useState<Record<string,string>>({});
  const [testResult, setTestResult] = useState<Record<string,{status:string; statusCode:number|null; duration:number; errorMessage?:string|null}>>({});
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // #1328: list read via TanStack Query (was fetch + useEffect + AbortController).
  const { data: webhooksData, isLoading: loading, error: webhooksError, refetch: refetchWebhooks } = useApiQuery<{ data?: Webhook[] }>(
    WEBHOOKS_QUERY,
    '/api/tenant/webhooks', { enabled: canManage },
  );
  const webhooks = webhooksData?.data ?? [];
  // #2872: this branched on `webhooksError` alone, and create / edit / the
  // `is_active` toggle / delete / test all invalidate the key — so the state after
  // pressing Toggle was the roster vanishing behind an outage banner, with a signing
  // secret in `secretVisible` (shown once, by design) gone with it. Never-read is the
  // outage; read-then-refused keeps the rows and says they are the last read.
  const failed = Boolean(webhooksError) && !webhooksData;
  const stale = Boolean(webhooksError) && Boolean(webhooksData);
  const reason = webhooksError?.message || 'no response from the server';

  const invalidate = () => queryClient.invalidateQueries({ queryKey: WEBHOOKS_QUERY });

  const loadDeliveries = async (id: string) => {
    if (deliveries[id]) return;
    // #3408: the canonical client reports a refused read instead of leaving
    // deliveries[id] undefined and the panel on its spinner forever (#2829).
    const result = await fetchJsonSafe<{ data?: Delivery[] }>(`/api/tenant/webhooks/${id}/deliveries`);
    if (result.status === 'ok') { setDeliveries(p => ({...p, [id]:result.data.data??[]})); }
    else if (result.status === 'error') { setDeliveryErrors(p => ({ ...p, [id]: result.statusCode ? `HTTP ${result.statusCode}: ${result.message}` : result.message })); }
  };

  const retryDeliveries = (id: string) => {
    setDeliveryErrors(p => { const next = { ...p }; delete next[id]; return next; });
    void loadDeliveries(id);
  };

  const toggleExpand = (id: string) => {
    const next = expanded === id ? null : id;
    setExpanded(next);
    if (next) loadDeliveries(next);
  };

  const createMutation = useMutation({
    mutationFn: async (payload: { name: string; url: string; events: string[] }) => {
      // #3408: a refused create throws with the server's reason to onError.
      return fetchJsonOrThrow<{ data: { id: string; signing_secret?: string } }>('/api/tenant/webhooks', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (d) => {
      toast.success('Webhook created');
      const secret = d.data.signing_secret;
      if (secret) setSecretVisible(p => ({...p, [d.data.id]: secret}));
      setShowCreate(false); setForm({ name:'', url:'', events:[] });
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const editMutation = useMutation({
    mutationFn: async ({ id, payload }: { id: string; payload: { name: string; url: string; events: string[] } }) => {
      // #3408: a refused edit can no longer close the dialog as success.
      await fetchJsonOrThrow(`/api/tenant/webhooks/${id}`, {
        method:'PATCH', headers:{'Content-Type':'application/json'},
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      toast.success('Webhook updated');
      setShowEdit(false); setEditingWebhook(null); setForm({ name:'', url:'', events:[] });
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, current }: { id: string; current: boolean }) => {
      // #3408: a refused toggle can no longer invalidate as if it landed.
      await fetchJsonOrThrow(`/api/tenant/webhooks/${id}`, { method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ is_active: !current }) });
    },
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      // #3408: a refused delete can no longer toast success.
      await fetchJsonOrThrow(`/api/tenant/webhooks/${id}`, { method:'DELETE' });
    },
    onSuccess: () => { toast.success('Deleted'); invalidate(); },
  });

  const testMutation = useMutation({
    mutationFn: async (id: string) => {
      // #3408: a refused test reports the server's reason instead of a fake result.
      const d = await fetchJsonOrThrow<{ data: TestDelivery }>(`/api/tenant/webhooks/${id}/test`, { method: 'POST' });
      return { id, data: d.data };
    },
    onSuccess: ({ id, data: d }) => {
      setTestResult(p => ({...p, [id]: d}));
      if (d.status === 'delivered') {
        toast.success(`Test delivered in ${d.duration}ms (${d.statusCode})`);
      } else {
        toast.error(`Test failed: ${d.errorMessage || d.statusCode}`);
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const saving = createMutation.isPending || editMutation.isPending;
  const testing = testMutation.isPending ? testMutation.variables : null;

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateForm(webhookFormSchema, form);
    if (!validation.success) {
      toast.error(validation.errors._form || Object.values(validation.errors)[0] || 'Please check the form and try again.');
      return;
    }
    createMutation.mutate(form);
  };

  const edit = async (e: React.FormEvent) => {
    e.preventDefault(); if (!editingWebhook) return;
    const validation = validateForm(webhookFormSchema, form);
    if (!validation.success) {
      toast.error(validation.errors._form || Object.values(validation.errors)[0] || 'Please check the form and try again.');
      return;
    }
    editMutation.mutate({ id: editingWebhook.id, payload: form });
  };

  const startEdit = (wh: Webhook) => {
    setEditingWebhook(wh);
    setForm({ name: wh.name, url: wh.url, events: wh.events || [] });
    setShowEdit(true);
  };

  const toggleEvent = (event: string) =>
    setForm(f => ({...f, events: f.events.includes(event) ? f.events.filter(e => e !== event) : [...f.events, event]}));

  const toggleActive = (id: string, current: boolean) => toggleMutation.mutate({ id, current });

  const del = (id: string) => {
    void confirmThen('Delete this webhook?', async () => {
      deleteMutation.mutate(id);
    });
  };

  const copySecret = (id: string) => {
    const secret = secretVisible[id];
    if (secret) navigator.clipboard.writeText(secret);
    toast.success('Signing secret copied');
  };

  const testWebhook = (id: string) => testMutation.mutate(id);

  if (identityReady && !isAdmin) return <AdminOnlyNotice what="webhooks" />; // finder4 #7: reads are admin-only
  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold">Webhooks</h1>
          <p className="text-sm text-muted-foreground">Send real-time events to external services when things happen in NuCRM</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/tenant/settings/webhooks/logs" className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent hover:border-violet-300 transition-colors">
            <ExternalLink className="w-3.5 h-3.5" />Logs
          </Link>
          <Link href="/tenant/settings/webhooks/dlq" className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent hover:border-violet-300 transition-colors">
            <AlertTriangle className="w-3.5 h-3.5" />DLQ
          </Link>
          {canManage && <button onClick={() => setShowCreate(true)} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
            <Plus className="w-4 h-4"/>Add Webhook
          </button>}
        </div>
      </div>

      {/* Create form */}
      {showCreate && (
        <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">New Webhook</h3>
            <button onClick={() => setShowCreate(false)} aria-label="Close new webhook form"><X className="w-4 h-4 text-muted-foreground" /></button>
          </div>
          <form onSubmit={create} className="space-y-4">
            <div>
              <label htmlFor="wh-name" className="block text-xs font-medium text-muted-foreground mb-1">Name *</label>
              <input id="wh-name" value={form.name} onChange={e => setForm(f => ({...f, name:e.target.value}))} required className={inp} placeholder="e.g. Zapier Integration" autoFocus />
            </div>
            <div>
              <label htmlFor="wh-endpoint-url" className="block text-xs font-medium text-muted-foreground mb-1">Endpoint URL *</label>
              <input id="wh-endpoint-url" type="url" value={form.url} onChange={e => setForm(f => ({...f, url:e.target.value}))} required className={inp} placeholder="https://hooks.zapier.com/..." />
            </div>
            <div>
              <span id="wh-events-create" className="block text-xs font-medium text-muted-foreground mb-1">Events to listen to</span>
              <div className="space-y-3" role="group" aria-labelledby="wh-events-create">
                {WEBHOOK_EVENT_GROUPS.map(group => (
                  <div key={group.label}>
                    <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">{group.label}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {group.events.map(event => (
                        <label key={event} className={cn('flex items-center gap-2 p-2 rounded-lg border cursor-pointer transition-colors text-sm',
                          form.events.includes(event) ? 'border-violet-300 bg-violet-50 dark:border-violet-700 dark:bg-violet-950/20' : 'border-border hover:bg-accent')}>
                          <input type="checkbox" checked={form.events.includes(event)} onChange={() => toggleEvent(event)} className="hidden" />
                          <div className={cn('w-4 h-4 rounded border flex items-center justify-center',
                            form.events.includes(event) ? 'bg-violet-600 border-violet-600' : 'border-border')}>
                            {form.events.includes(event) && <Check className="w-3 h-3 text-white" />}
                          </div>
                          <span className="text-xs font-mono">{event}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {form.events.length === 0 && <p className="text-xs text-muted-foreground mt-2">Select at least one event to listen for</p>}
              <p className="text-xs text-muted-foreground mt-1">{form.events.length} event{form.events.length !== 1 ? 's' : ''} selected</p>
            </div>
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
              <button type="submit" disabled={saving||!form.name||!form.url||!form.events.length}
                className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Create Webhook
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit form */}
      {showEdit && editingWebhook && (
        <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">Edit Webhook</h3>
            <button aria-label="Close" onClick={() => { setShowEdit(false); setEditingWebhook(null); }}><X className="w-4 h-4 text-muted-foreground" /></button>
          </div>
          <form onSubmit={edit} className="space-y-4">
            <div>
              <label htmlFor="wh-name-2" className="block text-xs font-medium text-muted-foreground mb-1">Name *</label>
              <input id="wh-name-2" value={form.name} onChange={e => setForm(f => ({...f, name:e.target.value}))} required className={inp} placeholder="e.g. Zapier Integration" autoFocus />
            </div>
            <div>
              <label htmlFor="wh-endpoint-url-2" className="block text-xs font-medium text-muted-foreground mb-1">Endpoint URL *</label>
              <input id="wh-endpoint-url-2" type="url" value={form.url} onChange={e => setForm(f => ({...f, url:e.target.value}))} required className={inp} placeholder="https://hooks.zapier.com/..." />
            </div>
            <div>
              <span id="wh-events-edit" className="block text-xs font-medium text-muted-foreground mb-1">Events to listen to</span>
              <div className="space-y-3" role="group" aria-labelledby="wh-events-edit">
                {WEBHOOK_EVENT_GROUPS.map(group => (
                  <div key={group.label}>
                    <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">{group.label}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {group.events.map(event => (
                        <label key={event} className={cn('flex items-center gap-2 p-2 rounded-lg border cursor-pointer transition-colors text-sm',
                          form.events.includes(event) ? 'border-violet-300 bg-violet-50 dark:border-violet-700 dark:bg-violet-950/20' : 'border-border hover:bg-accent')}>
                          <input type="checkbox" checked={form.events.includes(event)} onChange={() => toggleEvent(event)} className="hidden" />
                          <div className={cn('w-4 h-4 rounded border flex items-center justify-center',
                            form.events.includes(event) ? 'bg-violet-600 border-violet-600' : 'border-border')}>
                            {form.events.includes(event) && <Check className="w-3 h-3 text-white" />}
                          </div>
                          <span className="text-xs font-mono">{event}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {form.events.length === 0 && <p className="text-xs text-muted-foreground mt-2">Select at least one event to listen for</p>}
              <p className="text-xs text-muted-foreground mt-1">{form.events.length} event{form.events.length !== 1 ? 's' : ''} selected</p>
            </div>
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => { setShowEdit(false); setEditingWebhook(null); }} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
              <button type="submit" disabled={saving||!form.name||!form.url||!form.events.length}
                className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Update Webhook
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Webhook list */}
      {stale && (
        <InlineErrorState
          message={`Could not refresh the webhook roster, so the endpoints below are the last read: ${reason}`}
          onRetry={refetchWebhooks}
        />
      )}
      {loading ? [...Array(2)].map((_,i) => <div key={i} className="h-20 bg-muted rounded-2xl animate-pulse" />) :
      failed ? (
        <InlineErrorState message={`Failed to load your webhooks: ${reason}`} onRetry={refetchWebhooks} />
      ) : webhooks.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <Globe className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No webhooks</p>
          <p className="text-sm text-muted-foreground mt-1">Connect NuCRM to Zapier, Make, or any external service</p>
          {canManage && <button onClick={() => setShowCreate(true)} className="mt-4 flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold mx-auto">
            <Plus className="w-4 h-4"/>Add Webhook
          </button>}
        </div>
      ) : (
        <div className="space-y-3">
          {webhooks.map(wh => (
            <div key={wh.id} className="rounded-2xl border border-border bg-card overflow-hidden">
              {/* Secret banner (shown once after creation) */}
              {secretVisible[wh.id] && (
                <div className="bg-amber-50 dark:bg-amber-950/20 border-b border-amber-200 dark:border-amber-800 px-4 py-3 flex items-center gap-3">
                  <div className="flex-1">
                    <p className="text-xs font-semibold text-amber-800 dark:text-amber-400">Save your signing secret — shown once!</p>
                    <code className="text-xs font-mono text-amber-700 dark:text-amber-500">{secretVisible[wh.id]}</code>
                  </div>
                  <button onClick={() => copySecret(wh.id)} aria-label="Copy signing secret" className="p-1.5 rounded-lg bg-amber-100 dark:bg-amber-950/40 text-amber-700">
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button onClick={() => setSecretVisible(p => { const q = {...p}; delete q[wh.id]; return q; })} aria-label="Hide signing secret" className="text-amber-500">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}
              <div className="p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className={cn('w-9 h-9 rounded-xl flex items-center justify-center shrink-0', wh.is_active ? 'bg-emerald-100 dark:bg-emerald-950/40' : 'bg-muted')}>
                    <Globe className={cn('w-4 h-4', wh.is_active ? 'text-emerald-600' : 'text-muted-foreground')} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold text-sm break-words">{wh.name}</p>
                      <span className={cn('text-[11px] font-bold px-2 py-0.5 rounded-full', wh.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-muted text-muted-foreground')}>
                        {wh.is_active ? 'Active' : 'Paused'}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground font-mono truncate">{wh.url}</p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-muted-foreground">
                      <span className="text-emerald-600 font-medium">{wh.delivered_count ?? 0} delivered</span>
                      {(wh.failed_count ?? 0) > 0 && <span className="text-red-500 font-medium">{wh.failed_count} failed</span>}
                    </div>
                  </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                    {canManage && <button onClick={() => startEdit(wh)} className="text-xs font-medium text-muted-foreground hover:text-violet-600 border border-border rounded-lg px-2.5 py-1 hover:border-violet-300 transition-colors">Edit</button>}
                    {canManage && <button onClick={() => toggleActive(wh.id, wh.is_active)} className="text-xs font-medium text-muted-foreground hover:text-violet-600 border border-border rounded-lg px-2.5 py-1 hover:border-violet-300 transition-colors">{wh.is_active ? 'Pause' : 'Enable'}</button>}
                    {canManage && <button
                      onClick={() => testWebhook(wh.id)}
                      disabled={testing === wh.id || !wh.is_active}
                      title="Send test event"
                      className="text-xs font-medium text-muted-foreground hover:text-emerald-600 border border-border rounded-lg px-2 py-1 hover:border-emerald-300 transition-colors disabled:opacity-50"
                    >
                      {testing === wh.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                    </button>}
                    <Link href="/tenant/settings/webhooks/logs" aria-label="View webhook delivery logs" className="text-xs font-medium text-muted-foreground hover:text-violet-600 border border-border rounded-lg px-2 py-1 hover:border-violet-300 transition-colors">
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                    <button onClick={() => toggleExpand(wh.id)} aria-label="Toggle recent deliveries" className="text-muted-foreground hover:text-foreground">
                      <ChevronDown className={cn('w-4 h-4 transition-transform', expanded === wh.id && 'rotate-180')} />
                    </button>
                    {canManage && <button onClick={() => del(wh.id)} aria-label={`Delete webhook ${wh.name}`} className="text-muted-foreground hover:text-red-500">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>}
                  </div>
                </div>

                {/* Delivery log */}
                {expanded === wh.id && (
                  <div className="mt-4 border-t border-border pt-4">
                    {testResult[wh.id] && (() => {
                      const tr = testResult[wh.id]!;
                      return (
                        <div className={cn('mb-3 p-3 rounded-lg border text-xs',
                          tr.status === 'delivered'
                            ? 'bg-emerald-50 border-emerald-200 dark:bg-emerald-950/20 dark:border-emerald-800'
                            : 'bg-red-50 border-red-200 dark:bg-red-950/20 dark:bg-red-950/20 dark:border-red-800')}>
                          <p className="font-semibold mb-1">Test Result</p>
                          <div className="flex items-center gap-3">
                            <span className={cn('font-bold', tr.status === 'delivered' ? 'text-emerald-700' : 'text-red-700')}>
                              {tr.status === 'delivered' ? 'Delivered' : 'Failed'}
                            </span>
                            {tr.statusCode && <span className="font-mono">HTTP {tr.statusCode}</span>}
                            <span>{tr.duration}ms</span>
                            {tr.errorMessage && <span className="text-red-500">{tr.errorMessage}</span>}
                          </div>
                        </div>
                      );
                    })()}
                    <p className="text-xs font-semibold text-muted-foreground mb-2">Recent Deliveries</p>
                    {(() => {
                      const dels = deliveries[wh.id];
                      if (!dels) {
                        if (deliveryErrors[wh.id]) return <InlineErrorState message={`Failed to load this webhook's deliveries: ${deliveryErrors[wh.id]}`} onRetry={() => retryDeliveries(wh.id)} />;
                        return <div className="flex justify-center py-4"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>;
                      }
                      if (dels.length === 0) return <p className="text-xs text-muted-foreground py-2">No deliveries yet</p>;
                      return (
                        <div className="space-y-1.5">
                          {dels.map((d: Delivery) => (
                          <div key={d.id} className="flex items-center gap-3 text-xs">
                            {d.status === 'delivered'
                              ? <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                              : d.status === 'failed'
                              ? <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                              : <Clock className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
                            <span className="font-mono text-muted-foreground">{d.event}</span>
                            {d.response_code && <span className={cn('px-1.5 py-0.5 rounded font-mono font-bold',
                              d.response_code < 300 ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700')}>
                              {d.response_code}
                            </span>}
                            <span className="text-muted-foreground ml-auto">{formatRelativeTime(d.created_at)}</span>
                          </div>
                        ))}
                      </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            </div>
          ))}

          {/* Documentation */}
          <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-2">
            <h4 className="text-sm font-semibold">Webhook payload format</h4>
            <pre className="text-xs font-mono bg-muted rounded-lg p-3 overflow-x-auto text-muted-foreground">{`{
  "id": "uuid",
  "event": "contact.created",
  "timestamp": "2026-03-22T10:00:00Z",
  "tenant_id": "your-org-id",
  "data": { /* event data */ }
}`}</pre>
            <p className="text-xs text-muted-foreground">All requests include <code className="bg-muted px-1 rounded">X-NuCRM-Signature</code> for verification.</p>
          </div>
        </div>
      )}
    </div>
  );
}
