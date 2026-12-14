/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Plus, Zap, ToggleLeft, ToggleRight, Trash2,
  Mail, Users, Calendar, TrendingUp, X, Loader2, Workflow,
  type LucideIcon } from 'lucide-react';
import { cn, formatRelativeTime } from '@/lib/utils';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

const TRIGGER_LABELS: Record<string,string> = {
  'contact.created':'Contact Created', 'contact.updated':'Contact Updated',
  'lead.created':'Lead Created',
  'contact.status_changed':'Contact Status Changed',
  'deal.created':'Deal Created', 'deal.stage_changed':'Deal Stage Changed',
  'deal.won':'Deal Won', 'deal.lost':'Deal Lost',
  'task.created':'Task Created', 'task.completed':'Task Completed',
  'task.overdue':'Task Overdue', 'form.submitted':'Form Submitted',
  'tag.added':'Tag Added', 'schedule.daily':'Daily Schedule',
  'schedule.weekly':'Weekly Schedule',
};
const ACTION_LABELS: Record<string,string> = {
  'send_email':'Send Email', 'send_whatsapp':'Send WhatsApp', 'send_sms':'Send SMS',
  'create_task':'Create Task', 'create_deal':'Create Deal', 'update_contact':'Update Contact',
  'assign_contact':'Assign Contact', 'add_tag':'Add Tag', 'remove_tag':'Remove Tag',
  'send_notification':'Send Notification', 'fire_webhook':'Fire Webhook', 'wait':'Wait (delay)',
  'enroll_sequence':'Enroll in Sequence',
};
const TRIGGER_ICONS: Record<string, LucideIcon> = {
  'contact.created': Users, 'deal.created': TrendingUp, 'deal.won': TrendingUp,
  'task.completed': Calendar, 'schedule.daily': Calendar, 'form.submitted': Mail,
};

interface AutomationWorkflow {
  id: string;
  name?: string | null;
  description?: string | null;
  trigger_type?: string | null;
  category?: string | null;
  is_prebuilt?: boolean;
  // prebuilt runtime state
  enabled?: boolean;
  run_count?: number;
  // custom fields
  is_active?: boolean;
  isActive?: boolean;
  success_count?: number | null;
  successCount?: number | null;
  last_run_at?: string | null;
  lastRunAt?: string | null;
  last_error?: string | null;
  actions?: { type?: string | null; config?: Record<string, string> }[];
}

// Prebuilt toggle workflows (existing system)
const PREBUILT: AutomationWorkflow[] = [
  { id:'welcome-email', name:'Welcome Email', description:'Send welcome email when contact is created',
    trigger_type:'contact.created', category:'Email', is_prebuilt: true },
  { id:'task-due-reminder', name:'Task Due Reminder', description:'Remind when task is due today (runs daily 9AM)',
    trigger_type:'schedule.daily', category:'Notifications', is_prebuilt: true },
  { id:'deal-stage-change', name:'Deal Stage Alert', description:'Notify team when deal moves to a new stage',
    trigger_type:'deal.stage_changed', category:'Notifications', is_prebuilt: true },
  { id:'lead-assigned', name:'Lead Assignment Notice', description:'Notify rep when a lead is assigned to them',
    trigger_type:'contact.updated', category:'Assignment', is_prebuilt: true },
  { id:'deal-won-celebration', name:'Deal Won Celebration', description:'Notify team when a deal is marked Won',
    trigger_type:'deal.won', category:'Email', is_prebuilt: true },
];

type Tab = 'prebuilt' | 'custom';

const WORKFLOWS_QUERY = ['tenant', 'automation', 'workflows'] as const;
const AUTOMATIONS_QUERY = ['tenant', 'automations'] as const;
const SEQUENCES_QUERY = ['tenant', 'sequences'] as const;

interface SequenceOption { id: string; name: string; status?: string | null }

interface PrebuiltRow { workflow_id?: string; workflowId?: string; enabled?: boolean; run_count?: number; runCount?: number; last_run_at?: string; lastRunAt?: string }

export default function AutomationPage() {
  const queryClient = useQueryClient();
  const [tab, setTab]               = useState<Tab>('prebuilt');
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState<{
    name:string; description:string; trigger_type:string; is_active:boolean;
    actions: { type:string; config:Record<string,string> }[];
  }>({
    name:'', description:'', trigger_type:'contact.created', is_active:true,
    actions: [{ type:'send_notification', config:{ title:'', body:'', subject:'', tag:'' } }],
  });

  // #1328: parallel on-mount reads via TanStack Query (was raw fetch + useEffect).
  const { data: pbData, isLoading: pbLoading, error: workflowsError, refetch: refetchWorkflows } = useApiQuery<{ data?: PrebuiltRow[] }>(
    WORKFLOWS_QUERY,
    '/api/tenant/automation/workflows',
  );
  const { data: cuData, isLoading: cuLoading, error: automationsError, refetch: refetchAutomations } = useApiQuery<{ data?: AutomationWorkflow[] }>(
    AUTOMATIONS_QUERY,
    '/api/tenant/automations',
  );
  // Only the create form's sequence picker needs this; a failed read leaves the
  // picker empty (with its hint) instead of failing the whole page.
  const { data: seqData } = useApiQuery<{ data?: SequenceOption[] }>(
    SEQUENCES_QUERY,
    '/api/tenant/sequences',
  );
  const sequences: SequenceOption[] = seqData?.data ?? [];
  const loading = pbLoading || cuLoading;

  // Merge static PREBUILT config with DB runtime state.
  const prebuilts: AutomationWorkflow[] = useMemo(() => {
    const rows = pbData?.data ?? [];
    return PREBUILT.map(p => {
      const db = rows.find(d => (d.workflowId ?? d.workflow_id) === p.id);
      return { ...p, enabled: db?.enabled ?? false, run_count: db?.runCount ?? db?.run_count ?? 0, last_run_at: db?.lastRunAt ?? db?.last_run_at };
    });
  }, [pbData]);
  // The list API returns camelCase columns; the page renders snake_case.
  const customs: AutomationWorkflow[] = useMemo(
    () => (cuData?.data ?? []).map(a => ({
      ...a,
      is_active: a.isActive ?? a.is_active ?? false,
      success_count: a.successCount ?? a.success_count ?? 0,
      last_run_at: a.lastRunAt ?? a.last_run_at ?? null,
    })),
    [cuData],
  );

  const togglePrebuiltMutation = useMutation({
    mutationFn: async ({ id, current }: { id: string; current: boolean }) => {
      // #3408: the canonical client throws with the server's reason, so a
      // refused toggle can no longer flash the success toast.
      await fetchJsonOrThrow('/api/tenant/automation/workflows', {
        method:'PATCH', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ workflow_id: id, enabled: !current }),
      });
      return current;
    },
    onSuccess: (current) => {
      toast.success(current ? 'Automation paused' : 'Automation enabled');
      queryClient.invalidateQueries({ queryKey: WORKFLOWS_QUERY });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleCustomMutation = useMutation({
    mutationFn: async ({ id, current }: { id: string; current: boolean }) => {
      // #3408: a refused toggle reaches onError with the server's reason.
      await fetchJsonOrThrow(`/api/tenant/automations/${id}`, {
        method:'PATCH', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ is_active: !current }),
      });
      return current;
    },
    onSuccess: (current) => {
      toast.success(current ? 'Automation paused' : 'Automation enabled');
      queryClient.invalidateQueries({ queryKey: AUTOMATIONS_QUERY });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteCustomMutation = useMutation({
    mutationFn: async (id: string) => {
      // #3408: a refused delete can no longer toast success.
      await fetchJsonOrThrow(`/api/tenant/automations/${id}`, { method:'DELETE' });
    },
    onSuccess: () => {
      toast.success('Deleted');
      queryClient.invalidateQueries({ queryKey: AUTOMATIONS_QUERY });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const createCustomMutation = useMutation({
    mutationFn: async () => {
      // #3408: a refused create can no longer close the dialog as success.
      await fetchJsonOrThrow('/api/tenant/automations', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify(form),
      });
    },
    onSuccess: () => {
      toast.success('Automation created');
      setShowCreate(false);
      setForm({ name:'', description:'', trigger_type:'contact.created', is_active:true,
        actions:[{ type:'send_notification', config:{ title:'', body:'', subject:'', tag:'' } }] });
      queryClient.invalidateQueries({ queryKey: AUTOMATIONS_QUERY });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Per-row spinner state derived from mutation variables.
  const toggling =
    togglePrebuiltMutation.isPending ? togglePrebuiltMutation.variables?.id :
    toggleCustomMutation.isPending ? toggleCustomMutation.variables?.id : null;
  const deleting = deleteCustomMutation.isPending ? deleteCustomMutation.variables : null;
  const saving = createCustomMutation.isPending;

  const togglePrebuilt = (id: string, current: boolean) => togglePrebuiltMutation.mutate({ id, current });

  const toggleCustom = (id: string, current: boolean) => toggleCustomMutation.mutate({ id, current });

  const deleteCustom = async (id: string) => {
    const automation = [...prebuilts, ...customs].find(a => a.id === id);
    await confirmThen(`Delete automation "${automation?.name || 'this automation'}"?`, async () => {
      deleteCustomMutation.mutate(id);
    });
  };

  const createCustom = (e: React.FormEvent) => {
    e.preventDefault();
    createCustomMutation.mutate();
  };

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";
  const totalEnabled = prebuilts.filter(p => p.enabled).length + customs.filter(c => c.is_active).length;

  // #2872: two reads, each judged by one error flag. TanStack Query keeps `data` when a
  // revalidation of a read that already succeeded fails, and every mutation on this page
  // invalidates on success — toggling a pre-built reloads WORKFLOWS_QUERY, creating,
  // toggling or deleting a custom automation reloads AUTOMATIONS_QUERY — so the ordinary
  // "the write worked, the reload did not" state replaced both lists with outage cards and
  // hid the very rows the operator had just changed.
  const workflowsFailed = Boolean(workflowsError) && !pbData;
  const workflowsStale = Boolean(workflowsError) && Boolean(pbData);
  const workflowsReason = workflowsError?.message || 'no response from the server';
  const automationsFailed = Boolean(automationsError) && !cuData;
  const automationsStale = Boolean(automationsError) && Boolean(cuData);
  const automationsReason = automationsError?.message || 'no response from the server';
  // `totalEnabled` and the two tab counters are sums of the reads, so a read that never
  // answered has no number to print. `prebuilts` is worse than that: it maps the static
  // PREBUILT config and only reads `enabled` off the rows, so with nothing in hand every
  // pre-built reports the shipped `false` and the header would say "0 active automations"
  // — the banner's own copy already warns about this, and the counter now agrees with it.
  const countersFailed = workflowsFailed || automationsFailed;

  return (
    <div className="max-w-[1600px] mx-auto space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2"><Zap className="w-5 h-5 text-violet-500"/>Automation</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            <span className="text-violet-600 font-semibold">{countersFailed ? '—' : totalEnabled}</span> active automation{!countersFailed && totalEnabled === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <a href="/tenant/automation/builder"
            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-border hover:bg-accent text-sm font-semibold transition-colors">
            <Workflow className="w-4 h-4"/>Open Builder
          </a>
          <button onClick={() => { setShowCreate(true); setTab('custom'); }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
            <Plus className="w-4 h-4"/>New Automation
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 p-1 bg-muted rounded-xl w-fit max-w-full overflow-x-auto">
        {(['prebuilt','custom'] as Tab[]).map(t => (
          <button key={t} onClick={() => setTab(t)}
            className={cn('px-4 py-2 rounded-lg text-sm font-medium transition-all shrink-0 whitespace-nowrap',
              tab === t ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground')}>
            {t === 'prebuilt'
              ? workflowsFailed ? 'Pre-built (—)' : `Pre-built (${prebuilts.filter(p=>p.enabled).length}/${prebuilts.length})`
              : automationsFailed ? 'Custom (—)' : `Custom (${customs.length})`}
          </button>
        ))}
      </div>

      {/* Create form */}
      {showCreate && (
        <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">New Custom Automation</h3>
            <button type="button" onClick={() => setShowCreate(false)} aria-label="Close create automation form"><X className="w-4 h-4 text-muted-foreground" /></button>
          </div>
          <form onSubmit={createCustom} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label htmlFor="auto-name" className="block text-xs font-medium text-muted-foreground mb-1">Name *</label>
                <input id="auto-name" value={form.name} onChange={e => setForm(f => ({...f, name: e.target.value}))} required className={inp} placeholder="e.g. Follow up after deal won" autoFocus />
              </div>
              <div>
                <label htmlFor="auto-trigger" className="block text-xs font-medium text-muted-foreground mb-1">Trigger *</label>
                <select id="auto-trigger" value={form.trigger_type} onChange={e => setForm(f => ({...f, trigger_type: e.target.value}))} className={inp}>
                  {Object.entries(TRIGGER_LABELS).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="auto-action" className="block text-xs font-medium text-muted-foreground mb-1">Action *</label>
                <select id="auto-action" value={form.actions[0]?.type} onChange={e => setForm(f => ({...f, actions:[{ type:e.target.value, config:{title:'',body:'',subject:'',tag:''} }]}))} className={inp}>
                  {Object.entries(ACTION_LABELS).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              {form.actions[0]?.type === 'send_notification' && (
                <>
                  <div>
                    <label htmlFor="auto-notification-title" className="block text-xs font-medium text-muted-foreground mb-1">Notification title</label>
                    <input id="auto-notification-title" value={form.actions[0]?.config?.['title'] ?? ''} onChange={e => setForm(f => ({...f, actions:[{type: f.actions[0]?.type ?? 'send_notification', config:{ title:e.target.value, body: f.actions[0]?.config?.['body'] ?? '' }}]}))} className={inp} placeholder="Use {{first_name}} for variables" />
                  </div>
                  <div>
                    <label htmlFor="auto-notification-body" className="block text-xs font-medium text-muted-foreground mb-1">Notification body</label>
                    <input id="auto-notification-body" value={form.actions[0]?.config?.['body'] ?? ''} onChange={e => setForm(f => ({...f, actions:[{type: f.actions[0]?.type ?? 'send_notification', config:{ title: f.actions[0]?.config?.['title'] ?? '', body:e.target.value }}]}))} className={inp} placeholder="Optional message" />
                  </div>
                </>
              )}
              {form.actions[0]?.type === 'send_email' && (
                <>
                  <div>
                    <label htmlFor="auto-email-subject" className="block text-xs font-medium text-muted-foreground mb-1">Email subject</label>
                    <input id="auto-email-subject" value={form.actions[0]?.config?.['subject'] ?? ''} onChange={e => setForm(f => ({...f, actions:[{type: f.actions[0]?.type ?? 'send_email', config:{ title: f.actions[0]?.config?.['title'] ?? '', body: f.actions[0]?.config?.['body'] ?? '', subject:e.target.value }}]}))} className={inp} placeholder="Subject line" />
                  </div>
                  <div className="col-span-2">
                    <label htmlFor="auto-email-body" className="block text-xs font-medium text-muted-foreground mb-1">Email body</label>
                    <textarea id="auto-email-body" rows={3} value={form.actions[0]?.config?.['body'] ?? ''} onChange={e => setForm(f => ({...f, actions:[{type: f.actions[0]?.type ?? 'send_email', config:{ title: f.actions[0]?.config?.['title'] ?? '', body:e.target.value, subject: f.actions[0]?.config?.['subject'] ?? '' }}]}))} className={inp} placeholder="Use {{first_name}}, {{email}}, {{company}} etc." />
                  </div>
                </>
              )}
              {form.actions[0]?.type === 'add_tag' && (
                <div>
                  <label htmlFor="auto-tag-to-add" className="block text-xs font-medium text-muted-foreground mb-1">Tag to add</label>
                  <input id="auto-tag-to-add" value={form.actions[0]?.config?.['tag'] ?? ''} onChange={e => setForm(f => ({...f, actions:[{type: f.actions[0]?.type ?? 'add_tag', config:{ title: f.actions[0]?.config?.['title'] ?? '', body: f.actions[0]?.config?.['body'] ?? '', tag:e.target.value }}]}))} className={inp} placeholder="tag-name" />
                </div>
              )}
              {form.actions[0]?.type === 'send_whatsapp' && (
                <>
                  <div>
                    <label htmlFor="auto-whatsapp-template-name" className="block text-xs font-medium text-muted-foreground mb-1">WhatsApp template name *</label>
                    <input id="auto-whatsapp-template-name" value={form.actions[0]?.config?.['template_name'] ?? ''} onChange={e => setForm(f => ({...f, actions:[{type:'send_whatsapp', config:{ ...(f.actions[0]?.config ?? {}), template_name:e.target.value }}]}))} className={inp} placeholder="e.g. welcome_message (approved in Meta)" />
                  </div>
                  <div>
                    <label htmlFor="auto-language" className="block text-xs font-medium text-muted-foreground mb-1">Language</label>
                    <input id="auto-language" value={form.actions[0]?.config?.['language'] ?? 'en'} onChange={e => setForm(f => ({...f, actions:[{type:'send_whatsapp', config:{ ...(f.actions[0]?.config ?? {}), language:e.target.value }}]}))} className={inp} placeholder="en" />
                  </div>
                </>
              )}
              {form.actions[0]?.type === 'enroll_sequence' && (
                <div className="col-span-2">
                  <label htmlFor="auto-sequence" className="block text-xs font-medium text-muted-foreground mb-1">Sequence *</label>
                  <select id="auto-sequence" value={form.actions[0]?.config?.['sequence_id'] ?? ''} onChange={e => setForm(f => ({...f, actions:[{type:'enroll_sequence', config:{ ...(f.actions[0]?.config ?? {}), sequence_id:e.target.value }}]}))} className={inp}>
                    <option value="">Select a sequence…</option>
                    {sequences.map(s => <option key={s.id} value={s.id}>{s.name}{s.status ? ` (${s.status})` : ''}</option>)}
                  </select>
                  {sequences.length === 0 && <p className="text-xs text-muted-foreground mt-1">No sequences yet — create one under Automation → Sequences first.</p>}
                </div>
              )}
            </div>
            <p className="text-xs text-muted-foreground">Variables: <code className="bg-muted px-1 rounded">{'{{first_name}}'}</code> <code className="bg-muted px-1 rounded">{'{{email}}'}</code> <code className="bg-muted px-1 rounded">{'{{company}}'}</code> <code className="bg-muted px-1 rounded">{'{{title}}'}</code> <code className="bg-muted px-1 rounded">{'{{stage}}'}</code></p>
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
              <button type="submit" disabled={saving || !form.name || (form.actions[0]?.type === 'send_whatsapp' && !form.actions[0]?.config?.['template_name']?.trim()) || (form.actions[0]?.type === 'enroll_sequence' && !form.actions[0]?.config?.['sequence_id'])} className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Create
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Pre-built tab */}
      {tab === 'prebuilt' && (
        <div className="space-y-3">
          {workflowsStale && (
            <InlineErrorState message={`Could not refresh, so the ON/OFF states below are the last read: ${workflowsReason}. A pre-built you just turned on or off may still be shown the other way.`} onRetry={refetchWorkflows} />
          )}
          {loading ? [...Array(5)].map((_,i) => <div key={i} className="h-20 bg-muted rounded-2xl animate-pulse" />) :
          workflowsFailed ? (
            <InlineErrorState message={`Failed to load which automations are running: ${workflowsReason}. The ON/OFF state in this list is then the shipped default, not your tenant's.`} onRetry={refetchWorkflows} />
          ) : prebuilts.map(w => {
            const Icon = TRIGGER_ICONS[w.trigger_type ?? ''] ?? Zap;
            return (
              <div key={w.id} className={cn('flex items-center gap-4 p-4 rounded-2xl border transition-all',
                w.enabled ? 'border-violet-200 dark:border-violet-800 bg-violet-50/30 dark:bg-violet-950/10' : 'border-border bg-card')}>
                <div className={cn('w-10 h-10 rounded-xl flex items-center justify-center shrink-0',
                  w.enabled ? 'bg-violet-100 dark:bg-violet-950/40' : 'bg-muted')}>
                  <Icon className={cn('w-5 h-5', w.enabled ? 'text-violet-600' : 'text-muted-foreground')} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-sm">{w.name}</p>
                  <p className="text-xs text-muted-foreground">{w.description}</p>
                  {(w.run_count ?? 0) > 0 && <p className="text-xs text-violet-600 mt-0.5">Ran {w.run_count} times{w.last_run_at ? ` · last ${formatRelativeTime(w.last_run_at)}` : ''}</p>}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className={cn('text-[10px] font-bold px-2 py-0.5 rounded-full',
                    w.enabled ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400' : 'bg-muted text-muted-foreground')}>
                    {w.enabled ? 'ON' : 'OFF'}
                  </span>
                  <button onClick={() => togglePrebuilt(w.id, w.enabled ?? false)} disabled={toggling === w.id}
                    className="text-muted-foreground hover:text-violet-600 transition-colors">
                    {toggling === w.id ? <Loader2 className="w-6 h-6 animate-spin" /> :
                      w.enabled ? <ToggleRight className="w-7 h-7 text-violet-600" /> : <ToggleLeft className="w-7 h-7" />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Custom tab */}
      {tab === 'custom' && (
        <div className="space-y-3">
          {automationsStale && (
            <InlineErrorState message={`Could not refresh, so the automations below are the last read: ${automationsReason}. One you just created, toggled or deleted is still shown the way it was.`} onRetry={refetchAutomations} />
          )}
          {loading ? [...Array(3)].map((_,i) => <div key={i} className="h-20 bg-muted rounded-2xl animate-pulse" />) :
          automationsFailed ? (
            <InlineErrorState message={`Failed to load your automations: ${automationsReason}`} onRetry={refetchAutomations} />
          ) : customs.length === 0 ? (
            <div className="text-center py-16 border border-dashed border-border rounded-2xl">
              <Zap className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              <p className="font-medium">No custom automations yet</p>
              <p className="text-sm text-muted-foreground mt-1">Create automations that run when CRM events happen</p>
              <button onClick={() => setShowCreate(true)} className="mt-4 flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold mx-auto hover:bg-violet-700">
                <Plus className="w-4 h-4" />Create First Automation
              </button>
            </div>
          ) : customs.map(a => {
            const Icon = TRIGGER_ICONS[a.trigger_type ?? ''] ?? Zap;
            return (
              <div key={a.id} className={cn('flex items-center gap-4 p-4 rounded-2xl border transition-all',
                a.is_active ? 'border-violet-200 dark:border-violet-800 bg-violet-50/30 dark:bg-violet-950/10' : 'border-border bg-card')}>
                <div className={cn('w-10 h-10 rounded-xl flex items-center justify-center shrink-0',
                  a.is_active ? 'bg-violet-100 dark:bg-violet-950/40' : 'bg-muted')}>
                  <Icon className={cn('w-5 h-5', a.is_active ? 'text-violet-600' : 'text-muted-foreground')} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-sm">{a.name}</p>
                  <p className="text-xs text-muted-foreground">When: <span className="font-medium">{TRIGGER_LABELS[a.trigger_type ?? ''] ?? a.trigger_type}</span>
                    {Array.isArray(a.actions) && a.actions.length > 0 && <> → {ACTION_LABELS[a.actions[0]?.type ?? ''] ?? a.actions[0]?.type}</>}
                  </p>
                  {(a.success_count ?? 0) > 0 && <p className="text-xs text-violet-600 mt-0.5">Ran {a.success_count} times{a.last_run_at ? ` · last ${formatRelativeTime(a.last_run_at)}` : ''}</p>}
                  {a.last_error && <p className="text-xs text-red-500 mt-0.5">Last error: {a.last_error}</p>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={cn('text-[10px] font-bold px-2 py-0.5 rounded-full',
                    a.is_active ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400' : 'bg-muted text-muted-foreground')}>
                    {a.is_active ? 'ON' : 'OFF'}
                  </span>
                  <button onClick={() => toggleCustom(a.id, a.is_active ?? false)} disabled={toggling === a.id}
                    className="text-muted-foreground hover:text-violet-600 transition-colors">
                    {toggling === a.id ? <Loader2 className="w-6 h-6 animate-spin" /> :
                      a.is_active ? <ToggleRight className="w-7 h-7 text-violet-600" /> : <ToggleLeft className="w-7 h-7" />}
                  </button>
                  <button onClick={() => deleteCustom(a.id)} disabled={deleting === a.id}
                    className="p-1.5 rounded-lg hover:bg-red-50 hover:text-red-500 text-muted-foreground transition-colors">
                    {deleting === a.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
