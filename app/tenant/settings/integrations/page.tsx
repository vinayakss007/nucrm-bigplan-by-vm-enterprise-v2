/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useRef, useId, useCallback } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';
import { Plug, Trash2, CheckCircle, XCircle, Globe, Mail, Zap, Send, Loader2 } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { cn, formatDate, apiFetch } from '@/lib/utils';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { useFocusTrap, useFocusRestore, useEscapeKey } from '@/lib/a11y';

const INTEGRATION_TYPES = [
  { id:'webhook', label:'Webhook',  icon:Globe, desc:'POST to any URL on CRM events (contact.created, deal.won, etc.)' },
  { id:'slack',   label:'Slack',   icon:Globe, desc:'Post notifications to a Slack channel via incoming webhook' },
  { id:'zapier',  label:'Zapier',  icon:Zap,   desc:'Connect to 6,000+ apps via Zapier webhook' },
  { id:'resend',  label:'Resend',  icon:Mail,  desc:'Override the default email provider with your own Resend account' },
  { id:'telegram', label:'Telegram', icon:Send, desc:'Get instant notifications on your phone via Telegram bot' },
  { id:'whatsapp', label:'WhatsApp', icon:Globe, desc:'Send WhatsApp messages via Meta Cloud API for customer communication' },
];

const FIELDS: Record<string,{key:string;label:string;type?:string;placeholder?:string}[]> = {
  webhook:[{key:'url',label:'Webhook URL',placeholder:'https://your-server.com/webhook'},{key:'secret',label:'Signing Secret (optional)',type:'password',placeholder:'hmac secret for signature verification'}],
  slack:  [{key:'webhook_url',label:'Slack Webhook URL',placeholder:'https://hooks.slack.com/services/T.../B.../...'},{key:'channel',label:'Channel (optional)',placeholder:'#general'}],
  zapier: [{key:'hook_url',label:'Zapier Webhook URL',placeholder:'https://hooks.zapier.com/hooks/catch/...'}],
  resend: [{key:'api_key',label:'Resend API Key',type:'password',placeholder:'re_...'},{key:'from_email',label:'From Email',placeholder:'noreply@yourcompany.com'}],
  telegram: [
    {key:'bot_token',label:'Bot Token',type:'password',placeholder:'123456789:ABCdefGHIjklMNOpqrsTUVwxyz'},
    {key:'chat_id',label:'Chat ID',placeholder:'123456789'},
  ],
  whatsapp: [
    {key:'phone_number_id',label:'Phone Number ID',placeholder:'Meta Cloud API Phone Number ID'},
    {key:'access_token',label:'Access Token',type:'password',placeholder:'EAA... (Meta access token)'},
    {key:'verify_token',label:'Verify Token',placeholder:'Your webhook verification token'},
    {key:'business_account_id',label:'Business Account ID',placeholder:'Meta Business Account ID'},
  ],
};

type IntegrationType = (typeof INTEGRATION_TYPES)[number];

interface ConnectedIntegration {
  id: string;
  type: string;
  name: string;
  createdAt: string;
  isActive: boolean;
}

const TEST_PAYLOADS: Record<string, Record<string, unknown>> = {
  webhook: { event:'contact.created', timestamp:new Date().toISOString(), data:{ id:'test-123', first_name:'Test', last_name:'Contact', email:'test@example.com' } },
  slack:   { text:'✅ NuCRM Slack integration test — this is working correctly!' },
  zapier:  { event:'test', contact:{ name:'Test Contact', email:'test@example.com' }, deal:{ title:'Test Deal', value:1000 } },
  telegram: { text:'✅ NuCRM Telegram integration test — this is working correctly!' },
};

function IntegrationModal({ type, onSaved, onClose }: {
  type: IntegrationType;
  onSaved: () => void;
  onClose: () => void;
}) {
  // #4488: dialog semantics + focus trap + Escape.
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);

  const [config, setConfig] = useState<Record<string,string>>({});
  const [name, setName]     = useState(type?.label||'');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const fields = FIELDS[type?.id] || [];
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/integrations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:type.id,name,config})});
      toast.success(`${name} connected`);onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed');
    }
    setSaving(false);
  };

  const testIntegration = async () => {
    if (type.id === 'telegram') {
      const botToken = config['bot_token'];
      const chatId = config['chat_id'];
      if (!botToken || !chatId) { toast.error('Enter Bot Token and Chat ID first'); return; }
      setTesting(true);
      try {
        await fetchJsonOrThrow(`/api/tenant/integrations/telegram/test`, {
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body: JSON.stringify({ bot_token: botToken, chat_id: chatId }),
        });
        toast.success('Test message sent! Check Telegram');
      } catch (err) {
        toast.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      }
      setTesting(false);
      return;
    }

    const url = config['url'] || config['webhook_url'] || config['hook_url'];
    if (!url) { toast.error('Enter the URL first'); return; }
    setTesting(true);
    try {
      const payload = TEST_PAYLOADS[type.id] || { test:true, timestamp: new Date().toISOString() };
      const res = await apiFetch(url, { method:'POST', headers:{'Content-Type':'application/json','X-NuCRM-Test':'true'}, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) });
      if (res.ok || (res.status >= 200 && res.status < 300)) {
        toast.success(`Test delivered — HTTP ${res.status}`);
      } else {
        toast.error(`Server responded ${res.status}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg.includes('abort') ? 'Timeout (8s) — check the URL' : `Error: ${msg}`);
    }
    setTesting(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{background:'rgba(0,0,0,0.6)'}}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-md animate-scale-in">
        <div className="flex items-center justify-between p-5 border-b border-border">
          <h2 id={titleId} className="font-semibold flex items-center gap-2"><type.icon className="w-4 h-4 text-muted-foreground"/> Connect {type.label}</h2>
          <button onClick={close} aria-label={`Close connect ${type.label} dialog`} className="w-7 h-7 rounded-lg hover:bg-accent flex items-center justify-center text-muted-foreground">✕</button>
        </div>
        <form onSubmit={save} className="p-5 space-y-4">
          <p className="text-xs text-muted-foreground bg-muted/30 rounded-lg p-2">{INTEGRATION_TYPES.find(t=>t.id===type.id)?.desc}</p>
          <div><label htmlFor="integrations-name" className="block text-xs font-medium text-muted-foreground mb-1">Name</label><input id="integrations-name" value={name} onChange={e=>setName(e.target.value)} required className={inp}/></div>
          {fields.map(f=>(
            <div key={f.key}>
              <label htmlFor={`integrations-${f.key}`} className="block text-xs font-medium text-muted-foreground mb-1">{f.label}</label>
              <input id={`integrations-${f.key}`} type={f.type||'text'} value={config[f.key]||''} onChange={e=>setConfig(p=>({...p,[f.key]:e.target.value}))} placeholder={f.placeholder} className={inp}/>
            </div>
          ))}
          {(type.id==='webhook'||type.id==='slack'||type.id==='zapier') && (
            <button type="button" onClick={testIntegration} disabled={testing}
              className="w-full py-2 rounded-xl border border-border hover:bg-accent text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-50 transition-colors">
              {testing?<Loader2 className="w-3.5 h-3.5 animate-spin"/>:<Send className="w-3.5 h-3.5"/>}
              {testing?'Sending test...':'Send Test Payload'}
            </button>
          )}
          {type.id==='telegram' && (
            <button type="button" onClick={testIntegration} disabled={testing}
              className="w-full py-2 rounded-xl border border-border hover:bg-accent text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-50 transition-colors">
              {testing?<Loader2 className="w-3.5 h-3.5 animate-spin"/>:<Send className="w-3.5 h-3.5"/>}
              {testing?'Sending test...':'Send Test Message'}
            </button>
          )}
          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">
              {saving?'Connecting...':'Connect'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function IntegrationsPage() {
  const queryClient = useQueryClient();
  const [addType, setAddType] = useState<IntegrationType | null>(null);

  // #1328: load connected integrations via TanStack Query (was raw fetch + useEffect).
  const { data, isLoading: loading, error, refetch } = useApiQuery<{ data?: ConnectedIntegration[] }>(
    ['tenant', 'integrations'],
    '/api/tenant/integrations',
  );
  const integrations: ConnectedIntegration[] = data?.data ?? [];
  // #2872: connecting, removing or switching an integration off ends in `reload()`, which
  // re-reads this key, and `useApiQuery` keeps the previous `data` when a revalidation
  // rejects. Branching on `error` alone therefore answered the ordinary post-save state
  // with "Failed to load integrations" over a list the page was still showing. A refusal
  // that left no data is an outage; a refusal that left data is a last read, and the
  // difference is worth saying out loud because the stale answer is safe to act on — the
  // connectors below are real, they are just not necessarily current.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const reload = () => queryClient.invalidateQueries({ queryKey: ['tenant', 'integrations'] });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      // #3408: a refused write must not quietly "succeed" and reload.
      const res = await fetchJsonSafe(`/api/tenant/integrations/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ is_active: !active }),
      });
      if (res.status !== 'ok') throw new Error(res.status === 'error' ? res.message : 'Request aborted');
    },
    onSuccess: reload,
    onError: (e: Error) => toast.error(e.message),
  });
  const toggle = (id: string, active: boolean) => toggleMutation.mutate({ id, active });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetchJsonSafe(`/api/tenant/integrations/${id}`, { method: 'DELETE' });
      if (res.status !== 'ok') throw new Error(res.status === 'error' ? res.message : 'Request aborted');
    },
    onSuccess: () => { toast.success('Removed'); reload(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const del = async (id: string) => {
    await confirmThen('Remove this integration?', async () => {
      deleteMutation.mutate(id);
    });
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <div><h1 className="text-lg font-bold flex items-center gap-2"><Plug className="w-5 h-5"/>Connections</h1><p className="text-sm text-muted-foreground">Connect NuCRM to external tools</p></div>

      {/* Available connectors */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {INTEGRATION_TYPES.map(t=>(
          <button key={t.id} onClick={()=>setAddType(t)}
            className="flex items-start gap-3 p-4 rounded-xl border border-border hover:border-violet-400/40 hover:bg-accent/30 text-left transition-all group">
            <div className="w-9 h-9 rounded-xl bg-muted flex items-center justify-center shrink-0 group-hover:bg-violet-50 dark:group-hover:bg-violet-950/30 transition-colors">
              <t.icon className="w-4 h-4 text-muted-foreground group-hover:text-violet-600"/>
            </div>
            <div>
              <p className="text-sm font-semibold">{t.label}</p>
              <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{t.desc.slice(0,60)}...</p>
            </div>
          </button>
        ))}
      </div>

      {/* Connected integrations */}
      {stale && (
        <InlineErrorState
          message={`Could not refresh the connected integrations, so the list below is the last read: ${reason}. A connector you just added, removed or switched off is still shown here in its old state — the tiles above still work, and a new read will replace this list when one succeeds.`}
          onRetry={refetch}
        />
      )}
      {loading ? <div className="admin-card p-5 animate-pulse h-20"/>
      : failed ? <InlineErrorState message={`Failed to load integrations: ${reason}`} onRetry={refetch} />
      : integrations.length > 0 && (
        <div className="admin-card overflow-hidden">
          <div className="px-5 py-3.5 border-b border-border"><p className="text-sm font-semibold">Connected ({integrations.length})</p></div>
          <div className="divide-y divide-border">
            {integrations.map(i=>{
              const typeMeta = INTEGRATION_TYPES.find(t=>t.id===i.type);
              const Icon = typeMeta?.icon||Plug;
              return (
                <div key={i.id} className="flex items-center gap-4 px-5 py-4">
                  <div className="w-9 h-9 rounded-xl bg-muted flex items-center justify-center shrink-0"><Icon className="w-4 h-4 text-muted-foreground"/></div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium">{i.name}</p>
                    <p className="text-xs text-muted-foreground capitalize">{i.type} · Added {formatDate(i.createdAt)}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button onClick={()=>toggle(i.id,i.isActive)}
                      className={cn('flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors', i.isActive?'border-emerald-300 text-emerald-700 bg-emerald-50 dark:border-emerald-700 dark:text-emerald-400 dark:bg-emerald-950/20':'border-border text-muted-foreground hover:bg-accent')}>
                      {i.isActive?<><CheckCircle className="w-3 h-3"/>Active</>:<><XCircle className="w-3 h-3"/>Inactive</>}
                    </button>
                    <button onClick={()=>del(i.id)} aria-label="Delete integration" className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/20 text-muted-foreground transition-colors">
                      <Trash2 className="w-3.5 h-3.5"/>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {!loading && !failed && !integrations.length && (
        <div className="text-center py-10"><Plug className="w-10 h-10 text-muted-foreground/20 mx-auto mb-3"/><p className="font-semibold text-sm mb-1">No integrations yet</p><p className="text-sm text-muted-foreground">Connect a tool above to get started</p></div>
      )}

      {addType && <IntegrationModal type={addType} onSaved={()=>{reload();setAddType(null);}} onClose={()=>setAddType(null)}/>}
    </div>
  );
}
