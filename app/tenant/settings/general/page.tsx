/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import Link from 'next/link';
import { useState, useEffect } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';
import { workspaceCurrencyFromSettings } from '@/lib/currency';
import Image from 'next/image';
import { Save, Globe, Palette, Download, Loader2,
  Link2, CheckCircle, AlertTriangle, Copy, Receipt } from 'lucide-react';
import toast from 'react-hot-toast';
import { cn, apiFetch } from '@/lib/utils';
import InlineErrorState from '@/components/shared/inline-error-state';
import { useSettingsIdentity } from '@/components/tenant/settings/settings-identity';

// Accessible switch row (matches the pattern used on the Preferences page).
function ToggleRow({ label, desc, checked, onChange }: { label: string; desc?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{label}</p>
        {desc && <p className="text-xs text-muted-foreground mt-0.5">{desc}</p>}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors mt-0.5',
          checked ? 'bg-violet-600' : 'bg-muted'
        )}>
        <span className={cn('inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform',
          checked ? 'translate-x-5' : 'translate-x-1')} />
      </button>
    </div>
  );
}

const INDUSTRIES = ['','Technology','Healthcare','Finance','Education','Retail','Manufacturing','Real Estate','Consulting','Marketing','Legal','Other'];
const TIMEZONES  = ['UTC','America/New_York','America/Chicago','America/Los_Angeles','Europe/London','Europe/Paris','Europe/Berlin','Asia/Dubai','Asia/Kolkata','Asia/Singapore','Asia/Tokyo','Australia/Sydney'];
const CURRENCIES = ['USD','EUR','GBP','INR','AED','SGD','AUD','CAD','JPY'];

interface SubdomainCheck {
  available?: boolean;
  current?: boolean;
  reason?: string;
}

interface WorkspaceData {
  name?: string;
  // #2949: GET /api/tenant/workspace serializes the Drizzle row with
  // camelCase aliases (primaryColor/customDomain/logoUrl/planId); only the
  // joined plans/subscriptions columns are snake_case (plan_name, max_*,
  // stripe_customer_id). Reading snake here silently yielded undefined, the
  // `|| default` seeds fired, and the first save wrote them over the tenant's
  // real brand colour and custom domain.
  primaryColor?: string;
  industry?: string;
  subdomain?: string;
  customDomain?: string;
  logoUrl?: string;
  faviconUrl?: string;
  planId?: string;
  // #5402: default_currency is the workspace currency; `currency` and
  // `localization.currency` are pre-#5402 keys read only as a fallback.
  settings?: { timezone?: string; default_currency?: string; currency?: string; autoInvoiceOnWon?: boolean; localization?: { currency?: string } };
  [key: string]: unknown;
}

export default function TenantGeneralSettings() {
  // #5021: saving the workspace is admin-only (PATCH /api/tenant/workspace) and export and branding
  // upload need settings.manage. Show the workspace read-only instead of 403ing after Save.
  const { isAdmin, can, ready } = useSettingsIdentity();
  const readOnly = ready && !isAdmin;
  const canExport = !ready || can('settings.manage');
  const [tenantOverride, setTenantOverride] = useState<WorkspaceData | null>(null);
  const [form, setForm]     = useState({ name:'', primary_color:'#7c3aed', industry:'', subdomain:'', custom_domain:'', logo_url:'', favicon_url:'', settings:{ timezone:'UTC', default_currency:'USD', autoInvoiceOnWon:false } });
  const [exporting, setExporting] = useState(false);
  const [checkingSubdomain, setCheckingSubdomain] = useState(false);
  const [uploadingKind, setUploadingKind] = useState<'logo'|'favicon'|null>(null);
  const [subdomainAvailable, setSubdomainAvailable] = useState<boolean|null>(null);
  const [subdomainReason, setSubdomainReason] = useState<string | null>(null);
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // #1328: load workspace via TanStack Query (was raw fetch + useEffect).
  const { data, error, refetch } = useApiQuery<{ data?: WorkspaceData }>(['tenant', 'workspace'], '/api/tenant/workspace');
  const fetchedTenant = data?.data ?? null;
  // Merge locally-saved values (from the save mutation) over the fetched data.
  const tenant: WorkspaceData | null = fetchedTenant ? { ...fetchedTenant, ...tenantOverride } : tenantOverride;

  // #2872: `error` was never bound here, so the read had no channel at all — a workspace
  // this page has never seen rendered as this form's own initial values, with a live Save
  // button. The refused refresh is what this page reaches by walking, not by writing:
  // nothing invalidates ['tenant','workspace'] — not this page's save (which only sets
  // `tenantOverride`) nor the three other readers of that key (`settings/admin`,
  // `settings/billing`, `settings/billing/subscription`) — but the payload survives in the
  // cache for gcTime and `staleTime: 30_000` makes the next mount revalidate it, and
  // `refetchOnReconnect` (not disabled in lib/query/client.tsx) re-fires it when the
  // browser comes back. When either reload fails, TanStack hands the page its previous
  // `data` with `error` set; the bare flag called that the same as a read that never
  // answered. `failed` is a workspace this session has never seen; `stale` is the last read.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  // Seed the editable form once the workspace loads.
  // #2949: this is the read→write boundary — the GET answers camelCase, the
  // PATCH contract (route.ts `body.primary_color` etc.) is snake_case, so the
  // form keeps the write shape and only this mapping names both.
  useEffect(() => {
    if (fetchedTenant) {
      setForm({
        name: fetchedTenant.name || '', primary_color: fetchedTenant.primaryColor || '#7c3aed',
        industry: fetchedTenant.industry || '', subdomain: fetchedTenant.subdomain || '',
        custom_domain: fetchedTenant.customDomain || '',
        logo_url: fetchedTenant.logoUrl || '', favicon_url: fetchedTenant.faviconUrl || '',
        settings: {
          timezone: fetchedTenant.settings?.timezone || 'UTC',
          default_currency: workspaceCurrencyFromSettings(fetchedTenant.settings),
          autoInvoiceOnWon: fetchedTenant.settings?.autoInvoiceOnWon === true,
        },
      });
    }
  }, [fetchedTenant]);

  const checkSubdomain = async (val: string) => {
    if (!val || val.length < 3) { setSubdomainAvailable(null); setSubdomainReason(null); return; }
    setCheckingSubdomain(true);
    const r = await fetchJsonSafe<SubdomainCheck>(`/api/tenant/subdomain/check?subdomain=${encodeURIComponent(val)}`);
    if (r.status === 'ok') {
      const { available, current, reason } = r.data;
      if (current) {
        setSubdomainAvailable(null);
        setSubdomainReason(null);
      } else {
        setSubdomainAvailable(Boolean(available));
        setSubdomainReason(typeof reason === 'string' ? reason : null);
      }
    } else {
      setSubdomainAvailable(null);
      setSubdomainReason(null);
    }
    setCheckingSubdomain(false);
  };

  const uploadBrandingImage = async (kind: 'logo' | 'favicon', file: File) => {
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) {
      toast.error('Choose a PNG, JPEG, GIF or WebP image'); return;
    }
    if (file.size > 2 * 1024 * 1024) { toast.error('Image must be 2 MB or smaller'); return; }
    setUploadingKind(kind);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('kind', kind);
      const res = await fetchJsonOrThrow<{ data?: { url?: string } }>('/api/tenant/branding/upload', { method: 'POST', body: fd });
      const url = res.data?.url;
      if (!url) throw new Error('Upload returned no file URL');
      setForm(f => ({ ...f, [kind === 'logo' ? 'logo_url' : 'favicon_url']: url }));
      toast.success(`${kind === 'logo' ? 'Logo' : 'Favicon'} uploaded — save to apply`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadingKind(null);
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const d = await fetchJsonOrThrow<{ data: WorkspaceData }>('/api/tenant/workspace', { method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify(form) });
      return d.data;
    },
    onSuccess: (d) => { toast.success('Settings saved'); setTenantOverride(prev => ({ ...prev, ...d })); },
    onError: (e: Error) => toast.error(e.message || 'Failed to save'),
  });
  const saving = saveMutation.isPending;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    // #2872: PATCH /api/tenant/workspace (route.ts:145-167) writes every field the body
    // carries — name, primary_color, industry, subdomain, custom_domain, and a shallow
    // merge of `settings` over the stored jsonb — and this payload sends all of them, so a
    // form nothing seeded writes its blanks and its UTC/USD over the real workspace. The
    // route's concurrency guard (route.ts:175) only engages on an `expectedUpdatedAt` the
    // page never sends, so nothing on the server stops it: the outage gate is the gate.
    if (failed) return;
    saveMutation.mutate();
  };

  const exportData = async () => {
    setExporting(true);
    try {
      // /api/tenant/export is POST-only ({ entity, format }); the old GET
      // always answered 405. Bundle one file per entity.
      const entities = ['contacts', 'companies', 'deals', 'leads', 'tasks', 'activities'];
      const bundle: Record<string, unknown> = {};
      for (const entity of entities) {
        const res = await apiFetch('/api/tenant/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entity, format: 'json' }),
        });
        if (!res.ok) throw new Error(`Export of ${entity} failed (${res.status})`);
        bundle[entity] = await res.json();
      }
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href=url; a.download=`nucrm_export_${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
      toast.success('Export downloaded');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const copySubdomainLink = () => {
    const url = `https://${form.subdomain}.nucrm.io`;
    navigator.clipboard.writeText(url);
    toast.success('Copied!');
  };

  const _baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://app.nucrm.io';

  return (
    <div className="space-y-5 animate-fade-in">
      <h1 className="text-lg font-bold">Workspace Settings</h1>

      {failed && (
        <InlineErrorState
          message={`Failed to load your workspace settings: ${reason}. Every field in this form is its own blank, not your workspace's answer — and Save is closed, because saving now would write those blanks over your name, subdomain, custom domain, brand colour and the timezone and currency deals and invoices are priced in.`}
          onRetry={refetch}
        />
      )}
      {stale && (
        <InlineErrorState
          message={`Could not refresh your workspace settings, so this form holds the last read: ${reason}. Saving now writes that last read plus your edits over anything changed since — a renamed workspace, an edited subdomain, a custom domain added or removed, a new timezone, currency or auto-invoice setting.`}
          onRetry={refetch}
        />
      )}

      {readOnly && (
        <p className="text-xs text-muted-foreground">View only. Changing workspace settings needs an administrator.</p>
      )}
      <form onSubmit={save} className="space-y-5">
        <fieldset disabled={readOnly} className="m-0 min-w-0 space-y-5 border-0 p-0">
        {/* Branding */}
        <div className="admin-card p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold"><Palette className="w-4 h-4 text-muted-foreground"/>Branding</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <span id="gen-logo-label" className="block text-xs font-medium text-muted-foreground mb-2">Logo</span>
              <div className="flex items-center gap-3" role="group" aria-labelledby="gen-logo-label">
                <div className="w-16 h-16 rounded-lg bg-muted flex items-center justify-center border border-border overflow-hidden">
                  {form.logo_url || tenant?.logoUrl ? (
                    <Image src={form.logo_url || (typeof tenant?.logoUrl === 'string' ? tenant.logoUrl : '')} className="w-full h-full object-contain" alt="Logo" width={64} height={64} />
                  ) : (
                    <Globe className="w-6 h-6 text-muted-foreground" />
                  )}
                </div>
                <div>
                  <label htmlFor="gen-logo-file" className={cn('cursor-pointer text-xs', uploadingKind === 'logo' ? 'text-muted-foreground' : 'text-violet-600 hover:text-violet-700')}>
                    {uploadingKind === 'logo' ? 'Uploading…' : 'Upload logo'}
                    <input id="gen-logo-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="hidden" disabled={uploadingKind !== null} onChange={e => {
                      const file = e.target.files?.[0];
                      if (file) void uploadBrandingImage('logo', file);
                      e.target.value = '';
                    }}/>
                  </label>
                  <p className="text-xs text-muted-foreground">PNG, JPG, GIF, WebP up to 2MB</p>
                </div>
              </div>
            </div>
            <div>
              <span id="gen-favicon-label" className="block text-xs font-medium text-muted-foreground mb-2">Favicon</span>
              <div className="flex items-center gap-3" role="group" aria-labelledby="gen-favicon-label">
                <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center border border-border overflow-hidden">
                  {form.favicon_url || tenant?.faviconUrl ? (
                    <Image src={form.favicon_url || (tenant?.faviconUrl as string) || ''} className="w-full h-full object-contain" alt="Favicon" width={64} height={64} />
                  ) : (
                    <Globe className="w-4 h-4 text-muted-foreground" />
                  )}
                </div>
                <div>
                  <label htmlFor="gen-favicon-file" className={cn('cursor-pointer text-xs', uploadingKind === 'favicon' ? 'text-muted-foreground' : 'text-violet-600 hover:text-violet-700')}>
                    {uploadingKind === 'favicon' ? 'Uploading…' : 'Upload favicon'}
                    <input id="gen-favicon-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="hidden" disabled={uploadingKind !== null} onChange={e => {
                      const file = e.target.files?.[0];
                      if (file) void uploadBrandingImage('favicon', file);
                      e.target.value = '';
                    }}/>
                  </label>
                  <p className="text-xs text-muted-foreground">32x32 PNG preferred</p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Basic info */}
        <div className="admin-card p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold"><Globe className="w-4 h-4 text-muted-foreground"/>Workspace Info</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="col-span-2">
              <label htmlFor="gen-workspace-name" className="block text-xs font-medium text-muted-foreground mb-1">Workspace Name</label>
              <input id="gen-workspace-name" value={form.name} onChange={e=>setForm(f=>({...f,name:e.target.value}))} required className={inp}/>
            </div>
            <div>
              <label htmlFor="gen-industry" className="block text-xs font-medium text-muted-foreground mb-1">Industry</label>
              <select id="gen-industry" value={form.industry} onChange={e=>setForm(f=>({...f,industry:e.target.value}))} className={inp}>
                {INDUSTRIES.map(i=><option key={i}>{i}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="gen-timezone" className="block text-xs font-medium text-muted-foreground mb-1">Timezone</label>
              <select id="gen-timezone" value={form.settings.timezone} onChange={e=>setForm(f=>({...f,settings:{...f.settings,timezone:e.target.value}}))} className={inp}>
                {TIMEZONES.map(t=><option key={t}>{t}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="gen-currency" className="block text-xs font-medium text-muted-foreground mb-1">Currency</label>
              <select id="gen-currency" value={form.settings.default_currency} onChange={e=>setForm(f=>({...f,settings:{...f.settings,default_currency:e.target.value}}))} className={inp}>
                {/* #5402: the localization and currency pages offer more codes; keep a stored one selectable. */}
                {(CURRENCIES.includes(form.settings.default_currency) ? CURRENCIES : [...CURRENCIES, form.settings.default_currency]).map(c=><option key={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="gen-brand-color" className="block text-xs font-medium text-muted-foreground mb-1 flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5"/>Brand Color
              </label>
              <div className="flex items-center gap-2">
                <input id="gen-brand-color" type="color" value={form.primary_color} onChange={e=>setForm(f=>({...f,primary_color:e.target.value}))} className="w-10 h-10 p-0.5 rounded-lg border border-border cursor-pointer"/>
                <input aria-label="Brand color value" value={form.primary_color} onChange={e=>setForm(f=>({...f,primary_color:e.target.value}))} className={inp+' flex-1'} placeholder="#7c3aed"/>
              </div>
            </div>
          </div>
        </div>

        {/* Subdomain */}
        <div className="admin-card p-5 space-y-3">
          <div>
            <p className="text-sm font-semibold flex items-center gap-2"><Link2 className="w-4 h-4 text-muted-foreground"/>Your CRM URL</p>
            <p className="text-xs text-muted-foreground mt-0.5">Give your team a memorable link to access the CRM</p>
          </div>
          <div>
            <label htmlFor="gen-subdomain" className="block text-xs font-medium text-muted-foreground mb-1">Subdomain</label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <input id="gen-subdomain"
                  value={form.subdomain}
                  onChange={e => {
                    const val = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g,'').slice(0,40);
                    setForm(f=>({...f,subdomain:val}));
                    setSubdomainAvailable(null);
                    setSubdomainReason(null);
                  }}
                  onBlur={e => checkSubdomain(e.target.value)}
                  className={inp + ' pr-8'}
                  placeholder="yourcompany"
                  maxLength={40}
                />
                {checkingSubdomain && <div className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 border-2 border-violet-500 border-t-transparent rounded-full animate-spin"/>}
                {!checkingSubdomain && subdomainAvailable===true && <CheckCircle className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-emerald-500"/>}
                {!checkingSubdomain && subdomainAvailable===false && <AlertTriangle className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-red-500"/>}
              </div>
              <span className="text-sm text-muted-foreground whitespace-nowrap">.nucrm.io</span>
            </div>
            {form.subdomain && (
              <div className="flex items-center justify-between mt-2 p-2 bg-muted/30 rounded-lg">
                <code className="text-xs text-violet-600 font-mono">https://{form.subdomain}.nucrm.io</code>
                <button type="button" onClick={copySubdomainLink} aria-label="Copy subdomain link" className="p-1 hover:bg-accent rounded transition-colors">
                  <Copy className="w-3.5 h-3.5 text-muted-foreground"/>
                </button>
              </div>
            )}
            {subdomainAvailable===false && <p className="text-xs text-red-500 mt-1">{subdomainReason || 'This subdomain is already taken. Try another.'}</p>}
          </div>
          <div>
            <label htmlFor="gen-custom-domain-optional-enterprise-plan" className="block text-xs font-medium text-muted-foreground mb-1">Custom Domain <span className="text-muted-foreground">(optional — Enterprise plan)</span></label>
            <input id="gen-custom-domain-optional-enterprise-plan"
              value={form.custom_domain}
              onChange={e=>setForm(f=>({...f,custom_domain:e.target.value}))}
              className={inp}
              placeholder="crm.yourcompany.com"
              disabled={tenant?.planId !== 'enterprise'}
            />
            {!failed && tenant?.planId !== 'enterprise' && (
              <p className="text-xs text-muted-foreground mt-1">Custom domains require the Enterprise plan. <Link href="/tenant/settings/billing" className="text-violet-600 hover:underline">Upgrade →</Link></p>
            )}
            {form.custom_domain && tenant?.planId==='enterprise' && (
              <div className="mt-2 p-3 bg-muted/30 rounded-lg space-y-1.5">
                <p className="text-xs font-semibold text-muted-foreground">DNS Setup Required</p>
                <p className="text-xs text-muted-foreground">Add a CNAME record pointing to:</p>
                <code className="text-xs bg-muted px-2 py-1 rounded block font-mono">app.nucrm.io</code>
                <p className="text-xs text-muted-foreground">Verification may take up to 24 hours.</p>
              </div>
            )}
          </div>
        </div>

        {/* Sales automation (#1817) */}
        <div className="admin-card p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold"><Receipt className="w-4 h-4 text-muted-foreground"/>Sales Automation</div>
          <ToggleRow
            label="Auto-create draft invoice when a deal is won"
            desc="When a deal moves to a won stage, generate a draft invoice from it (using an accepted quote's line items when available). Drafts are never sent automatically."
            checked={form.settings.autoInvoiceOnWon === true}
            onChange={v => setForm(f => ({ ...f, settings: { ...f.settings, autoInvoiceOnWon: v } }))}
          />
        </div>

        {!readOnly && (
          <button type="submit" disabled={saving || failed} className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors">
            {saving ? <Loader2 className="w-4 h-4 animate-spin"/> : <Save className="w-4 h-4"/>}
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        )}
        </fieldset>
      </form>

      {/* GDPR */}
      {canExport && <div className="admin-card p-5 border-dashed space-y-2">
        <p className="text-sm font-semibold">Data Export (GDPR Right to Portability)</p>
        <p className="text-xs text-muted-foreground">Download all workspace data as JSON — contacts, companies, deals, tasks, activities.</p>
        <button onClick={exportData} disabled={exporting} className="flex items-center gap-2 px-4 py-2 rounded-xl border border-border hover:bg-accent text-sm font-medium disabled:opacity-50 transition-colors">
          {exporting ? <Loader2 className="w-4 h-4 animate-spin"/> : <Download className="w-4 h-4"/>}
          {exporting ? 'Exporting...' : 'Export All Data'}
        </button>
      </div>}
    </div>
  );
}
