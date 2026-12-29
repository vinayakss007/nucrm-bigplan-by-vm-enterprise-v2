/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect } from 'react';
import { useApiQuery } from '@/lib/query/client';
import {
  Settings, Save, Mail, Globe, Shield, Loader2,
  CreditCard, AlertTriangle,
  ToggleLeft, ToggleRight, Info,
  Database, Zap, Eye, EyeOff, GitBranch,
  type LucideIcon,
} from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import toast from 'react-hot-toast';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { cn } from '@/lib/utils';

const PLANS = ['free','starter','pro','enterprise'];
const TIMEZONES = ['UTC','America/New_York','America/Chicago','America/Los_Angeles','Europe/London','Europe/Paris','Asia/Kolkata','Asia/Singapore','Asia/Tokyo','Australia/Sydney'];

// #1095: secret values are NEVER read back into client state. The server serves
// them redacted (****xxxx) and refuses to persist them (env-var only), so
// holding them in state only risked (a) posting a redacted value back / mixing
// redacted+real, and (b) exposing them via the show/hide toggle. These inputs
// are write-only: blank by default, and only sent if the admin types a new value.
const SECRET_KEYS = [
  'stripe_secret_key', 'stripe_webhook_secret', 'resend_api_key', 'smtp_pass', 'anthropic_api_key', 'github_issues_token',
] as const;
const isSecretKey = (k: string): boolean => (SECRET_KEYS as readonly string[]).includes(k);

export default function SuperAdminSettingsPage() {
  const [s, setS] = useState<Record<string, string>>({
    platform_name:'NuCRM', support_email:'', app_url:'',
    allow_signups:'true', require_email_verify:'true', maintenance_mode:'false',
    default_trial_days:'14', default_plan:'free', max_free_tenants:'1000',
    stripe_publishable_key:'', smtp_host:'', smtp_port:'587', smtp_user:'', smtp_from:'',
    default_timezone:'UTC', contact_score_enabled:'true',
    session_duration_days:'30', max_sessions_per_user:'10',
    backup_retention_days:'30', backup_bucket:'',
    ai_features_enabled:'false',
    github_issues_repo:'', github_issues_min_level:'error', github_issues_auto_report:'true',
  });
  // Write-only secret inputs, kept OUT of `s`. Empty means "leave unchanged".
  const [secrets, setSecrets] = useState<Record<string,string>>({});
  const [seeded, setSeeded]     = useState(false);
  const [saving, setSaving]     = useState(false);
  const [showKeys, setShowKeys] = useState<Record<string,boolean>>({});
  const [testEmail, setTestEmail] = useState('');
  const [testing, setTesting]   = useState(false);
  const [testResult, setTestResult] = useState<'ok'|'fail'|null>(null);

  // #1328: TanStack Query replaces fetch + useEffect + useState.
  const { data, isLoading, error: settingsError, refetch } = useApiQuery<{ data?: Record<string, unknown> }>(['superadmin', 'settings'], '/api/superadmin/settings');
  const loading = isLoading;

  // #2872: `settingsError` alone cannot tell "this read never answered" from "it answered and
  // this refresh was refused", and TanStack Query keeps `data` clean through the second one
  // (lib/query/client.tsx:47-58 — `staleTime: 30_000`, `refetchOnWindowFocus: false`, and
  // `refetchOnReconnect` left at its default). Nothing in the app invalidates
  // `['superadmin','settings']` and `save()` posts with a bare fetch, so the refused
  // revalidation here is not the operator's own action: it is the browser coming back online,
  // and the remount refetch that every later visit to Settings runs against the warm cache —
  // including the visit straight after a save, which this page never re-reads on purpose.
  // Either way the form below kept values the page could no longer confirm.
  // `failed` is a configuration that was never read; `stale` is the last read, still in hand.
  const failed = Boolean(settingsError) && !data;
  const stale = Boolean(settingsError) && Boolean(data);
  const reason = settingsError?.message || 'no response from the server';

  // Seed the editable form once settings load.
  useEffect(() => {
    if (!seeded && data?.data) {
      // #1095: never load secret values (even redacted) into client state.
      // Settings persist as strings; coerce any non-string values so state
      // stays Record<string, string> for the controlled inputs.
      const nonSecret = Object.fromEntries(
        Object.entries(data.data as Record<string, unknown>)
          .filter(([k]) => !isSecretKey(k))
          .map(([k, v]) => [k, v == null ? '' : String(v)])
      );
      setS(prev => ({...prev, ...nonSecret}));
      setSeeded(true);
    }
  }, [seeded, data]);

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setS(p=>({...p,[k]:e.target.value}));
  const toggle = (k: string) => setS(p=>({...p,[k]: p[k]==='true'?'false':'true'}));
  const bool = (k: string) => s[k]==='true';

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    // #2872: the audit below is why this returns — over a read that never answered the payload
    // would be this component's own defaults, and nothing on the server can refuse them.
    if (failed) return;
    setSaving(true);
    // #1095: send non-secret settings, plus only the secret fields the admin
    // actually typed (non-empty). Blank secret inputs are omitted so we never
    // overwrite with a redacted/empty value.
    // #2872 / epic rule #1 — which write survives which read, measured against
    // app/api/superadmin/settings/route.ts: POST (:124-192) takes the body as a free-form
    // record (platformSettingsSchema, lib/api/schemas/superadmin.ts:127-130 — no
    // `expectedUpdatedAt` field exists), then upserts EVERY allowed key it is given
    // (:141-165) with `set: { value: EXCLUDED.value }`. `concurrencyGuard`
    // (lib/api/concurrency.ts:39-70) is not imported there and passes even when it is,
    // so nothing on the server can refuse the collision — exactly the #2922 rate-limits
    // shape. Over a read that never answered, `seeded` is false and the payload is this
    // component's own `useState` defaults: `support_email`, `app_url`, `smtp_host`,
    // `smtp_user`, `smtp_from`, `backup_bucket`, `stripe_publishable_key` as '' and
    // `maintenance_mode`/`allow_signups`/`default_plan`/`max_free_tenants` as the
    // literals above — i.e. an outage would write empty strings and safe defaults over
    // the live platform configuration with no precondition to stop it. So `save` is
    // blocked on `failed`. Over `stale` the form holds the last read plus the operator's
    // own edits, and blocking it would make the page unable to do the one thing it is
    // for; the banner says what the next save costs instead.
    const typedSecrets = Object.fromEntries(
      Object.entries(secrets).filter(([, val]) => typeof val === 'string' && val.trim() !== '')
    );
    const payload = { ...s, ...typedSecrets };
    try { await fetchJsonOrThrow('/api/superadmin/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}); toast.success('Settings saved'); setSecrets({}); }
    catch (err) { toast.error(err instanceof Error ? err.message : 'Save failed'); }
    setSaving(false);
  };

  const sendTestEmail = async () => {
    if(!testEmail){toast.error('Enter email');return;}
    setTesting(true); setTestResult(null);
    try { await fetchJsonOrThrow('/api/tenant/email/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({to:testEmail})}); setTestResult('ok'); toast.success('Test email sent'); }
    catch (err) { setTestResult('fail'); toast.error(err instanceof Error ? err.message : 'Email failed'); }
    setTesting(false);
  };

  const inp  = "w-full px-3 py-2 rounded-lg border border-white/10 bg-white/5 text-sm text-white placeholder-white/20 focus:outline-none focus:border-violet-500";
  const lbl  = "block text-xs font-medium text-white/50 mb-1";
  const Tog  = ({k,label,desc}:{k:string;label:string;desc?:string}) => (
    <div className="flex items-center justify-between py-2">
      <div><p className="text-sm text-white">{label}</p>{desc&&<p className="text-xs text-white/40 mt-0.5">{desc}</p>}</div>
      <button type="button" onClick={()=>toggle(k)} className={cn('flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors',bool(k)?'bg-emerald-500/20 text-emerald-400':'bg-white/5 text-white/30')}>
        {bool(k)?<><ToggleRight className="w-4 h-4"/>ON</>:<><ToggleLeft className="w-4 h-4"/>OFF</>}
      </button>
    </div>
  );
  const Sec  = ({icon:Icon,title,desc,badge,children}:{icon:LucideIcon;title:string;desc?:string;badge?:string;children:React.ReactNode}) => (
    <div className="rounded-xl border border-white/10 bg-white/[0.03]">
      <div className="flex items-center gap-3 px-5 py-3.5 border-b border-white/10">
        <div className="w-8 h-8 rounded-lg bg-violet-500/20 flex items-center justify-center shrink-0"><Icon className="w-4 h-4 text-violet-400"/></div>
        <div className="flex-1"><div className="flex items-center gap-2"><p className="text-sm font-semibold text-white">{title}</p>{badge&&<span className="text-[10px] bg-violet-500/20 text-violet-400 px-1.5 py-0.5 rounded-full">{badge}</span>}</div>{desc&&<p className="text-xs text-white/40">{desc}</p>}</div>
      </div>
      <div className="p-5 space-y-4">{children}</div>
    </div>
  );
  // #1095: secret fields are write-only — bound to `secrets` (never `s`), blank
  // by default. Typing a value stages it for save; leaving blank keeps the
  // current env-configured value. Non-secret keys keep the old `s`-bound behavior.
  const PwdInp = ({k,placeholder,id}:{k:string;placeholder:string;id?:string}) => {
    const secret = isSecretKey(k);
    const value = secret ? (secrets[k] ?? '') : (s[k] || '');
    const onChange = secret
      ? (e: React.ChangeEvent<HTMLInputElement>) => setSecrets(p => ({...p, [k]: e.target.value}))
      : set(k);
    return (
      <div className="relative">
        <input
          id={id}
          type={showKeys[k]?'text':'password'}
          value={value}
          onChange={onChange}
          placeholder={secret ? 'Set via env var — type to override (leave blank to keep current)' : placeholder}
          autoComplete="off"
          className={inp+' pr-10'}
        />
        <button type="button" onClick={()=>setShowKeys(p=>({...p,[k]:!p[k]}))} className="absolute right-3 top-1/2 -translate-y-1/2 text-white/30 hover:text-white/60">
          {showKeys[k]?<EyeOff className="w-4 h-4"/>:<Eye className="w-4 h-4"/>}
        </button>
      </div>
    );
  };

  // #2872: `isLoading` is true only until this read answers for the first time, so it can
  // never stand in for either arm below — a refused refresh leaves it false with the last
  // read still filling the form. The sentence stays about the wait.
  if(loading) return <div className="flex items-center gap-3 text-white/40 p-4"><Loader2 className="w-4 h-4 animate-spin"/>Loading settings...</div>;

  return (
    <div className="max-w-6xl space-y-5 animate-fade-in">
      <div>
        <h1 className="text-lg font-bold text-white flex items-center gap-2"><Settings className="w-5 h-5 text-violet-400"/>Platform Settings</h1>
        <p className="text-xs text-white/40">All settings persist to the database and take effect immediately</p>
      </div>

      {failed && (
        <InlineErrorState
          message={`Failed to load the platform settings: ${reason}. Every value in this form is the page's own default, not a setting the server reported.`}
          onRetry={() => void refetch()}
        />
      )}

      {stale && (
        <InlineErrorState
          message={`Could not refresh the platform settings, so this form is the last read: ${reason}. Another admin's change since then is not in it, and saving now writes every field below over whatever the server holds.`}
          onRetry={() => void refetch()}
        />
      )}

      {bool('maintenance_mode')&&(
        <div className="flex items-center gap-3 p-4 rounded-xl bg-red-500/10 border border-red-500/20">
          <AlertTriangle className="w-5 h-5 text-red-400 shrink-0"/>
          <div><p className="text-sm font-bold text-red-400">Maintenance Mode Active</p><p className="text-xs text-red-400/60">Non-super-admin users see a maintenance page.</p></div>
        </div>
      )}

      <form onSubmit={save} className="space-y-4">
        {/* General */}
        <Sec icon={Globe} title="General" desc="Platform identity and public-facing settings">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label htmlFor="sa-platform-name" className={lbl}>Platform Name</label><input id="sa-platform-name" value={s['platform_name']||''} onChange={set('platform_name')} className={inp} placeholder="NuCRM"/></div>
            <div><label htmlFor="sa-support-email" className={lbl}>Support Email</label><input id="sa-support-email" type="email" value={s['support_email']||''} onChange={set('support_email')} className={inp} placeholder="support@yourcrm.com"/></div>
            <div className="col-span-2"><label htmlFor="sa-app-url-used-in-emails" className={lbl}>App URL <span className="text-white/20">(used in emails)</span></label><input id="sa-app-url-used-in-emails" value={s['app_url']||''} onChange={set('app_url')} className={inp} placeholder="https://app.yourcrm.com"/></div>
            <div><label htmlFor="sa-default-timezone" className={lbl}>Default Timezone</label>
              <select id="sa-default-timezone" value={s['default_timezone']||'UTC'} onChange={set('default_timezone')} className={inp}>
                {TIMEZONES.map(t=><option key={t} value={t} className="bg-slate-900">{t}</option>)}
              </select>
            </div>
          </div>
        </Sec>

        {/* Access */}
        <Sec icon={Shield} title="Access & Security" desc="Who can sign up, login requirements, session policy">
          <Tog k="allow_signups" label="Allow Public Signups" desc="Anyone can create an account at /auth/signup"/>
          <Tog k="require_email_verify" label="Require Email Verification" desc="Users must verify before accessing the app"/>
          <Tog k="maintenance_mode" label="Maintenance Mode" desc="Shows maintenance page to all non-super-admin users"/>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/5">
            <div><label htmlFor="sa-session-duration-days" className={lbl}>Session Duration (days)</label><input id="sa-session-duration-days" type="number" value={s['session_duration_days']||'30'} onChange={set('session_duration_days')} min="1" max="365" className={inp}/></div>
            <div><label htmlFor="sa-max-sessions-per-user" className={lbl}>Max Sessions per User</label><input id="sa-max-sessions-per-user" type="number" value={s['max_sessions_per_user']||'10'} onChange={set('max_sessions_per_user')} min="1" max="100" className={inp}/></div>
          </div>
        </Sec>

        {/* Billing */}
        <Sec icon={CreditCard} title="Billing & Plans" desc="Defaults for new signups and trial settings" badge="Affects new accounts">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label htmlFor="sa-default-plan" className={lbl}>Default Plan</label>
              <select id="sa-default-plan" value={s['default_plan']||'free'} onChange={set('default_plan')} className={inp}>
                {PLANS.map(p=><option key={p} value={p} className="bg-slate-900 capitalize">{p}</option>)}
              </select>
            </div>
            <div><label htmlFor="sa-free-trial-duration-days" className={lbl}>Free Trial Duration (days)</label><input id="sa-free-trial-duration-days" type="number" value={s['default_trial_days']||'14'} onChange={set('default_trial_days')} min="0" max="365" className={inp}/></div>
            <div><label htmlFor="sa-max-free-tier-tenants-0-unlimited" className={lbl}>Max Free Tier Tenants (0=unlimited)</label><input id="sa-max-free-tier-tenants-0-unlimited" type="number" value={s['max_free_tenants']||'1000'} onChange={set('max_free_tenants')} min="0" className={inp}/></div>
          </div>
          <div className="pt-3 border-t border-white/5">
            <p className="text-xs font-semibold text-white/50 uppercase tracking-wide mb-3">Stripe Integration</p>
            <div className="space-y-2">
              <div><label htmlFor="sa-stripe-publishable-key" className={lbl}>Stripe Publishable Key</label><input id="sa-stripe-publishable-key" value={s['stripe_publishable_key']||''} onChange={set('stripe_publishable_key')} className={inp} placeholder="pk_live_..."/></div>
              <div><label htmlFor="sa-stripe-secret-key" className={lbl}>Stripe Secret Key</label><PwdInp id="sa-stripe-secret-key" k="stripe_secret_key" placeholder="sk_live_..."/></div>
              <div><label htmlFor="sa-stripe-webhook-secret" className={lbl}>Stripe Webhook Secret</label><PwdInp id="sa-stripe-webhook-secret" k="stripe_webhook_secret" placeholder="whsec_..."/></div>
            </div>
            <div className="mt-2 p-2 rounded-lg bg-white/5 flex items-center gap-2">
              <Info className="w-3.5 h-3.5 text-blue-400 shrink-0"/>
              <p className="text-xs text-white/40">Webhook endpoint: <code className="text-violet-400">/api/webhooks/stripe</code></p>
            </div>
          </div>
        </Sec>

        {/* Email */}
        <Sec icon={Mail} title="Email Configuration" desc="Email provider for system notifications, invites, and reminders">
          <p className="text-xs text-white/40 bg-white/5 rounded-lg p-3">Configure via environment variables for security. Use test button to verify.</p>
          <div className="space-y-3">
            <div><label htmlFor="sa-resend-api-key-preferred" className={lbl}>Resend API Key <span className="text-white/20">(preferred)</span></label><PwdInp id="sa-resend-api-key-preferred" k="resend_api_key" placeholder="re_..."/></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label htmlFor="sa-smtp-host-fallback" className={lbl}>SMTP Host <span className="text-white/20">(fallback)</span></label><input id="sa-smtp-host-fallback" value={s['smtp_host']||''} onChange={set('smtp_host')} className={inp} placeholder="smtp.gmail.com"/></div>
              <div><label htmlFor="sa-smtp-port" className={lbl}>SMTP Port</label><input id="sa-smtp-port" value={s['smtp_port']||'587'} onChange={set('smtp_port')} className={inp}/></div>
              <div><label htmlFor="sa-smtp-username" className={lbl}>SMTP Username</label><input id="sa-smtp-username" value={s['smtp_user']||''} onChange={set('smtp_user')} className={inp} placeholder="user@gmail.com"/></div>
              <div><label htmlFor="sa-smtp-password" className={lbl}>SMTP Password</label><PwdInp id="sa-smtp-password" k="smtp_pass" placeholder="App password..."/></div>
              <div className="col-span-2"><label htmlFor="sa-from-address" className={lbl}>From Address</label><input id="sa-from-address" value={s['smtp_from']||''} onChange={set('smtp_from')} className={inp} placeholder="NuCRM <noreply@yourcrm.com>"/></div>
            </div>
          </div>
          <div className="flex items-center gap-2 pt-2 border-t border-white/5">
            <input type="email" value={testEmail} onChange={e=>setTestEmail(e.target.value)} placeholder="test@example.com" className={inp+' flex-1'}/>
            <button type="button" onClick={sendTestEmail} disabled={testing} className="flex items-center gap-2 px-4 py-2 rounded-lg border border-white/10 text-xs text-white/60 hover:text-white disabled:opacity-40 shrink-0 transition-colors">
              {testing?<Loader2 className="w-3.5 h-3.5 animate-spin"/>:<Mail className="w-3.5 h-3.5"/>}Send Test
            </button>
            {testResult&&<span className={cn('text-xs shrink-0',testResult==='ok'?'text-emerald-400':'text-red-400')}>{testResult==='ok'?'✓ Sent':'✗ Failed'}</span>}
          </div>
        </Sec>

        {/* CRM Features */}
        <Sec icon={Zap} title="CRM Features" desc="Toggle product features platform-wide">
          <Tog k="contact_score_enabled" label="Contact Scoring" desc="Automatically score contacts based on activity"/>
          <Tog k="ai_features_enabled" label="AI Features" desc="Show AI features to workspaces"/>
          {bool('ai_features_enabled')&&(
            <>
              <div><label htmlFor="sa-anthropic-api-key" className={lbl}>Anthropic API Key</label><PwdInp id="sa-anthropic-api-key" k="anthropic_api_key" placeholder="sk-ant-..."/></div>
              <p className="text-xs text-white/40">
                Platform AI keys serve every workspace that has no key of its own. Add them under{' '}
                <a href="/superadmin/token-control" className="underline">Token Control</a> (service = openai, anthropic, groq, deepseek, opencode or subq; mark it primary),
                or set <code>ANTHROPIC_API_KEY</code> on the server. A key typed here is not stored.
              </p>
            </>
          )}
        </Sec>

        {/* Backups */}
        <Sec icon={Database} title="Backup Configuration" desc="Automated backup settings">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label htmlFor="sa-retention-days" className={lbl}>Retention (days)</label><input id="sa-retention-days" type="number" value={s['backup_retention_days']||'30'} onChange={set('backup_retention_days')} min="1" max="365" className={inp}/></div>
            <div><label htmlFor="sa-s3-r2-bucket-name" className={lbl}>S3/R2 Bucket Name</label><input id="sa-s3-r2-bucket-name" value={s['backup_bucket']||''} onChange={set('backup_bucket')} className={inp} placeholder="my-crm-backups"/></div>
          </div>
        </Sec>

        {/* GitHub Error Reporting */}
        <Sec icon={GitBranch} title="GitHub Error Reporting" desc="Automatically or manually file runtime errors as GitHub Issues">
          <Tog k="github_issues_auto_report" label="Auto-File Runtime Errors to GitHub" desc="Automatically open deduplicated GitHub issues when server errors occur"/>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="sa-target-repository-owner-repo" className={lbl}>Target Repository (owner/repo)</label>
              <input id="sa-target-repository-owner-repo" value={s['github_issues_repo']||''} onChange={set('github_issues_repo')} className={inp} placeholder="owner/repo"/>
            </div>
            <div>
              <label htmlFor="sa-minimum-severity-for-auto-filing" className={lbl}>Minimum Severity for Auto-Filing</label>
              <select id="sa-minimum-severity-for-auto-filing" value={s['github_issues_min_level']||'error'} onChange={set('github_issues_min_level')} className={inp}>
                <option value="warning" className="bg-slate-900">Warning &amp; above</option>
                <option value="error" className="bg-slate-900">Error &amp; Fatal (recommended)</option>
                <option value="fatal" className="bg-slate-900">Fatal only</option>
              </select>
            </div>
            <div className="col-span-2">
              <label htmlFor="sa-github-token-github-issues-token-env-var" className={lbl}>GitHub Token <span className="text-white/20">(GITHUB_ISSUES_TOKEN env var)</span></label>
              <PwdInp id="sa-github-token-github-issues-token-env-var" k="github_issues_token" placeholder="ghp_..."/>
            </div>
          </div>
        </Sec>

        {/* Danger zone */}
        <Sec icon={AlertTriangle} title="Danger Zone" desc="Irreversible — use with caution">
          <div className="space-y-2">
            {[
              { label:'Purge Trash in My Workspace (30+ days old)', action:async()=>{
                // PP-045: this button lives on the platform settings page but calls the
                // tenant-scoped /api/tenant/trash, so it purges the signed-in admin's own
                // workspace only. Say that plainly instead of widening a destructive
                // action to every tenant (a product decision, tracked separately).
                await confirmThen('Permanently purge trash items older than 30 days in YOUR workspace only? Other tenants are not touched. This cannot be undone.', async()=>{
                  try { const d=await fetchJsonOrThrow<{purged?:number}>('/api/tenant/trash',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({purge_all:true})}); toast.success(`Purged ${d.purged??0} items from this workspace`); }
                  catch (err) { toast.error(err instanceof Error ? err.message : 'Purge failed'); }
                });
              }},
              { label:'Run Cleanup (sessions/rate limits)', action:async()=>{
                await confirmThen('Run cleanup to remove stale sessions and rate limit entries?', async()=>{
                  // #1087: authenticated as super admin via the session cookie —
                  // do NOT send a (blank) cron secret from the browser.
                  const r = await fetchJsonSafe('/api/cron/cleanup',{method:'POST',credentials:'same-origin'});
                  // 423 is #2539's lock refusal: the job is running elsewhere, not broken.
                  if (r.status === 'error' && r.statusCode === 423) { toast('Cleanup is already running — this request was skipped'); return; }
                  if (r.status !== 'ok') { toast.error(r.status === 'error' ? r.message : 'Cleanup failed'); return; }
                  toast.success('Cleanup triggered');
                });
              }},
            ].map(a=>(
              <div key={a.label} className="flex items-center justify-between p-3 rounded-lg border border-red-500/15 bg-red-500/5">
                <p className="text-xs text-white/60">{a.label}</p>
                <button type="button" onClick={a.action} className="px-3 py-1.5 rounded-lg border border-red-500/30 text-red-400 text-xs hover:bg-red-500/10 transition-colors">{a.label.split(' ')[0]}</button>
              </div>
            ))}
          </div>
        </Sec>

        <button type="submit" disabled={saving || failed} className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors">
          {saving?<Loader2 className="w-4 h-4 animate-spin"/>:<Save className="w-4 h-4"/>}
          {saving?'Saving...':'Save All Settings'}
        </button>
      </form>
    </div>
  );
}
