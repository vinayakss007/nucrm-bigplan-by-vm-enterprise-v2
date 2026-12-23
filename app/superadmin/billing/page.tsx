/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useRef, useId, useCallback } from 'react';
import { useApiQuery } from '@/lib/query/client';
import { CreditCard, Plus, Edit, X, Save, Loader2, Users, Zap, Crown, Package } from 'lucide-react';
import { cn } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import toast from 'react-hot-toast';
import { useFocusTrap, useFocusRestore, useEscapeKey } from '@/lib/a11y';
import InlineErrorState from '@/components/shared/inline-error-state';
import PlanOfferingsPanel from '@/components/superadmin/plan-offerings-panel';

const FEATURE_OPTIONS = ['contacts','deals','tasks','automations','forms','reports','sequences','products','quotes','ai','api_access','custom_roles','custom_domain','sso','audit_logs','dedicated_support'];

const AI_FEATURE_OPTIONS = [
  { key: 'ai_draft', label: 'Auto-Draft', desc: 'AI email/call/note drafting' },
  { key: 'ai_lead_scoring', label: 'Lead Scoring', desc: 'Predict who to call next' },
  { key: 'ai_at_risk', label: 'At-Risk Deals', desc: 'Stalled deal detection' },
  { key: 'ai_sentiment', label: 'Sentiment Analysis', desc: 'Text sentiment scoring' },
  { key: 'ai_lead_warming', label: 'Lead Warming', desc: 'Festival/birthday messages' },
  { key: 'ai_summarize', label: 'Summarize', desc: 'TL;DR for any record' },
  { key: 'ai_activity_log', label: 'AI Activity Log', desc: 'Token/cost tracking' },
];

interface Plan {
  id: string;
  name: string;
  price_monthly: number;
  price_yearly: number;
  max_users: number;
  max_contacts: number;
  max_deals: number;
  max_automations: number;
  max_forms: number;
  max_api_calls_day: number;
  max_storage_gb: number;
  features: string[];
  sort_order: number;
}

interface PlanFormProps {
  plan?: Plan;
  onSave: () => void;
  onClose: () => void;
}

function PlanForm({ plan, onSave, onClose }: PlanFormProps) {
  const [f, setF] = useState({
    id: plan?.id || '', name: plan?.name || '', price_monthly: plan?.price_monthly || 0,
    price_yearly: plan?.price_yearly || 0, max_users: plan?.max_users || 5,
    max_contacts: plan?.max_contacts || 1000, max_deals: plan?.max_deals || 500,
    max_automations: plan?.max_automations || 5, max_forms: plan?.max_forms || 3,
    max_api_calls_day: plan?.max_api_calls_day || 1000, max_storage_gb: plan?.max_storage_gb || 1,
    features: plan?.features || [], sort_order: plan?.sort_order || 99,
  });
  const [saving, setSaving] = useState(false);
  // #4488: dialog semantics + focus trap + Escape.
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);
  const inp = "w-full px-3 py-2 rounded-lg border border-white/10 bg-white/5 text-sm text-white placeholder-white/20 focus:outline-none focus:border-violet-500";

  const toggleFeature = (feat: string) => setF(p => ({
    ...p, features: p.features.includes(feat) ? p.features.filter((x:string)=>x!==feat) : [...p.features, feat],
  }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true);
    const method = plan ? 'PATCH' : 'POST';
    const body = plan ? { ...f, id: plan.id } : f;
    // #3408: canonical client throws on a refused save with the server's message.
    try {
      await fetchJsonOrThrow('/api/superadmin/plans', { method, headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
      toast.success(plan ? 'Plan updated' : 'Plan created'); onSave(); onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed');
    }
    setSaving(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{background:'rgba(0,0,0,0.8)'}}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 shadow-2xl" style={{background:'hsl(222,28%,9%)'}}>
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-white/10">
          <p id={titleId} className="text-sm font-bold text-white">{plan ? 'Edit Plan' : 'Create Plan'}</p>
          <button onClick={close} aria-label="Close plan editor" className="text-white/30 hover:text-white"><X className="w-4 h-4"/></button>
        </div>
        <form onSubmit={save} className="p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {!plan && <div><label htmlFor="sab-plan-id-unique-slug" className="block text-xs font-medium text-white/50 mb-1">Plan ID (unique slug)</label><input id="sab-plan-id-unique-slug" value={f.id} onChange={e=>setF(p=>({...p,id:e.target.value.toLowerCase().replace(/\s+/g,'-')}))} required className={inp} placeholder="pro-plus"/></div>}
            <div className={plan?'col-span-2':''}><label htmlFor="sab-display-name" className="block text-xs font-medium text-white/50 mb-1">Display Name</label><input id="sab-display-name" value={f.name} onChange={e=>setF(p=>({...p,name:e.target.value}))} required className={inp} placeholder="Pro"/></div>
            <div><label htmlFor="sab-monthly-price" className="block text-xs font-medium text-white/50 mb-1">Monthly Price ($)</label><input id="sab-monthly-price" type="number" value={f.price_monthly} onChange={e=>setF(p=>({...p,price_monthly:Number(e.target.value)}))} min="0" className={inp}/></div>
            <div><label htmlFor="sab-yearly-price" className="block text-xs font-medium text-white/50 mb-1">Yearly Price ($)</label><input id="sab-yearly-price" type="number" value={f.price_yearly} onChange={e=>setF(p=>({...p,price_yearly:Number(e.target.value)}))} min="0" className={inp}/></div>
          </div>
          <div>
            <p className="text-xs font-semibold text-white/50 uppercase tracking-wide mb-3">Limits <span className="text-white/20 normal-case">(use -1 for unlimited)</span></p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {[
                ['max_users','Users'],['max_contacts','Contacts'],['max_deals','Deals'],
                ['max_automations','Automations'],['max_forms','Forms'],['max_api_calls_day','API Calls/day'],['max_storage_gb','Storage (GB)'],
              ].map(([key,label]) => (
                <div key={key}>
                  <label htmlFor={`sab-limit-${key}`} className="block text-xs font-medium text-white/40 mb-1">{label}</label>
                  <input id={`sab-limit-${key}`} type="number" value={f[key as keyof typeof f] as number} onChange={e=>setF(p=>({...p,[key as string]:Number(e.target.value)}))} className={inp}/>
                </div>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs font-semibold text-white/50 uppercase tracking-wide mb-3">Features</p>
            <div className="flex flex-wrap gap-2">
              {FEATURE_OPTIONS.map(feat => (
                <button key={feat} type="button" onClick={()=>toggleFeature(feat)}
                  className={cn('px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors capitalize', f.features.includes(feat)?'border-violet-500/50 bg-violet-500/20 text-violet-400':'border-white/10 text-white/30 hover:text-white/60')}>
                  {feat.replace(/_/g,' ')}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs font-semibold text-white/50 uppercase tracking-wide mb-3">AI Features</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {AI_FEATURE_OPTIONS.map(ai => (
                <button key={ai.key} type="button" onClick={()=>toggleFeature(ai.key)}
                  className={cn(
                    'flex items-start gap-3 px-3 py-2.5 rounded-lg border text-left transition-colors',
                    f.features.includes(ai.key)
                      ? 'border-emerald-500/50 bg-emerald-500/10'
                      : 'border-white/10 hover:border-white/20'
                  )}>
                  <div className={cn(
                    'mt-0.5 w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 transition-colors',
                    f.features.includes(ai.key)
                      ? 'border-emerald-500 bg-emerald-500'
                      : 'border-white/20'
                  )}>
                    {f.features.includes(ai.key) && (
                      <svg className="w-2.5 h-2.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className={cn('text-xs font-semibold', f.features.includes(ai.key) ? 'text-emerald-400' : 'text-white/60')}>{ai.label}</p>
                    <p className="text-[10px] text-white/30 mt-0.5">{ai.desc}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
          <div className="flex gap-2 pt-2 border-t border-white/10 justify-end">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-white/10 text-xs text-white/50 hover:text-white">Cancel</button>
            <button type="submit" disabled={saving} className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold disabled:opacity-50">
              {saving?<Loader2 className="w-3.5 h-3.5 animate-spin"/>:<Save className="w-3.5 h-3.5"/>}{saving?'Saving...':'Save Plan'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function BillingPage() {
  const [editPlan, setEditPlan] = useState<Plan | null>(null);
  const [creating, setCreating] = useState(false);
  const [offeringsPlan, setOfferingsPlan] = useState<Plan | null>(null);

  // #1328: TanStack Query replaces fetch + useEffect + useState.
  const plansQuery = useApiQuery<{ data?: Plan[] }>(['superadmin', 'plans'], '/api/superadmin/plans');
  const tenantsQuery = useApiQuery<{ data?: { plan_id: string; status: string }[] }>(['superadmin', 'tenants'], '/api/superadmin/tenants');
  const plans: Plan[] = plansQuery.data?.data ?? [];
  const tenants: { plan_id: string; status: string }[] = tenantsQuery.data?.data ?? [];
  const loading = plansQuery.isLoading || tenantsQuery.isLoading;
  // #2872: both reads are bound as whole result objects and read only `.data`, so a
  // failed plans read collapsed the grid to zero cards ("no plans") and a failed tenants
  // read collapsed every `planCounts` to `{active:0, trialing:0}` — a false all-clear on
  // subscriber counts. `useApiQuery` keeps `data` through a refused revalidation, so the
  // outage and the last read are split apart here; a messageless error still prints text.
  const plansFailed = Boolean(plansQuery.error) && !plansQuery.data;
  const plansStale = Boolean(plansQuery.error) && Boolean(plansQuery.data);
  const plansReason = plansQuery.error?.message || 'no response from the server';
  const tenantsFailed = Boolean(tenantsQuery.error) && !tenantsQuery.data;
  const tenantsStale = Boolean(tenantsQuery.error) && Boolean(tenantsQuery.data);
  const tenantsReason = tenantsQuery.error?.message || 'no response from the server';

  // Re-load both reads after a plan is created/edited (was `load()`).
  const reload = () => { plansQuery.refetch(); tenantsQuery.refetch(); };

  const planCounts: Record<string,{active:number;trialing:number}> = {};
  tenants.forEach(t => {
    if (!planCounts[t.plan_id]) planCounts[t.plan_id]={active:0,trialing:0};
    if (t.status==='active') planCounts[t.plan_id]!.active++;
    if (t.status==='trialing') planCounts[t.plan_id]!.trialing++;
  });

  const PLAN_ICONS: Record<string, React.ComponentType<{ className?: string }>> = { free:Users, starter:Zap, pro:Crown, enterprise:Crown };
  const PLAN_COLORS: Record<string,string> = { free:'text-white/40', starter:'text-blue-400', pro:'text-violet-400', enterprise:'text-amber-400' };

  return (
    <div className="space-y-5 max-w-6xl">
      {(editPlan != null || creating) && <PlanForm plan={editPlan ?? undefined} onSave={reload} onClose={()=>{setEditPlan(null);setCreating(false);}}/>}
      {offeringsPlan && <PlanOfferingsPanel planId={offeringsPlan.id} planName={offeringsPlan.name} onClose={() => setOfferingsPlan(null)} />}

      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-white flex items-center gap-2"><CreditCard className="w-5 h-5 text-violet-400"/>Plans & Billing</h1>
          <p className="text-xs text-white/30">Manage subscription plans and features</p>
        </div>
        <button onClick={()=>setCreating(true)} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold transition-colors">
          <Plus className="w-4 h-4"/>New Plan
        </button>
      </div>

      {/* #2872: the refused refreshes keep the cards they did not replace; only an outage
          that never produced a list swaps the grid itself (below). Reachability: "New Plan"
          above stays clickable over any stale read. */}
      {plansStale && (
        <InlineErrorState
          message={`Could not refresh the plans, so the cards below are the last read: ${plansReason}. A plan you just created or edited may not be reflected — open it to check before saving again.`}
          onRetry={() => void plansQuery.refetch()}
        />
      )}
      {tenantsFailed && (
        <InlineErrorState
          message={`Could not load tenant subscriber counts (${tenantsReason}) — the "—" figures on the cards are a failed request, not plans with no subscribers.`}
          onRetry={() => void tenantsQuery.refetch()}
        />
      )}
      {tenantsStale && (
        <InlineErrorState
          message={`Could not refresh the tenant counts, so the Active/Trialing figures on the cards are the last read: ${tenantsReason}.`}
          onRetry={() => void tenantsQuery.refetch()}
        />
      )}

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[...Array(4)].map((_,i)=><div key={i} className="rounded-xl border border-white/10 h-60 animate-pulse bg-white/5"/>)}
        </div>
      ) : plansFailed ? (
        <InlineErrorState
          message={`Could not load the plans — this is a failed request, not a tenant with no plans. (${plansReason})`}
          onRetry={() => void plansQuery.refetch()}
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {plans.map(plan => {
            const Icon = PLAN_ICONS[plan.id] || Zap;
            const counts = planCounts[plan.id] || {active:0,trialing:0};
            return (
              <div key={plan.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-5 flex flex-col">
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <Icon className={cn('w-4 h-4', PLAN_COLORS[plan.id]||'text-white/40')}/>
                      <p className="font-bold text-white capitalize">{plan.name}</p>
                    </div>
                    <p className={cn('text-xl font-bold', PLAN_COLORS[plan.id]||'text-white/40')}>
                      {plan.price_monthly>0?`$${plan.price_monthly}/mo`:'Free'}
                    </p>
                    {plan.price_yearly>0&&<p className="text-xs text-white/30">${plan.price_yearly}/yr</p>}
                  </div>
                  <div className="flex items-center gap-1">
                    <button onClick={()=>setOfferingsPlan(plan)} className="p-1.5 rounded-lg hover:bg-white/10 text-white/30 hover:text-white transition-colors" title="Module Offerings">
                      <Package className="w-3.5 h-3.5"/>
                    </button>
                    <button onClick={()=>setEditPlan(plan)} aria-label={`Edit plan ${plan.name}`} className="p-1.5 rounded-lg hover:bg-white/10 text-white/30 hover:text-white transition-colors">
                      <Edit className="w-3.5 h-3.5"/>
                    </button>
                  </div>
                </div>
                <div className="space-y-1.5 text-xs text-white/40 flex-1">
                  {[
                    ['Users', plan.max_users<0?'Unlimited':plan.max_users],
                    ['Contacts', plan.max_contacts<0?'Unlimited':plan.max_contacts?.toLocaleString()],
                    ['Deals', plan.max_deals<0?'Unlimited':plan.max_deals?.toLocaleString()],
                    ['API calls/day', plan.max_api_calls_day<0?'Unlimited':plan.max_api_calls_day?.toLocaleString()],
                  ].map(([label,value]) => (
                    <div key={label} className="flex justify-between">
                      <span>{label}</span><span className="text-white/60 font-medium">{value}</span>
                    </div>
                  ))}
                </div>
                {plan.features?.length>0 && (
                  <div className="flex flex-wrap gap-1 mt-3 pt-3 border-t border-white/5">
                    {(plan.features||[]).slice(0,4).map((f:string)=>(
                      <span key={f} className="text-[10px] bg-white/5 text-white/30 px-1.5 py-0.5 rounded capitalize">{f.replace(/_/g,' ')}</span>
                    ))}
                    {(plan.features||[]).length>4&&<span className="text-[10px] text-white/20">+{plan.features.length-4}</span>}
                  </div>
                )}
                <div className="mt-3 pt-3 border-t border-white/5 grid grid-cols-2 gap-1.5 text-center text-xs">
                  <div className="rounded-lg bg-emerald-500/10 py-1.5">
                    <p className="font-bold text-emerald-400">{tenantsFailed ? '—' : counts.active}</p>
                    <p className="text-white/30 text-[10px]">Active</p>
                  </div>
                  <div className="rounded-lg bg-amber-500/10 py-1.5">
                    <p className="font-bold text-amber-400">{tenantsFailed ? '—' : counts.trialing}</p>
                    <p className="text-white/30 text-[10px]">Trialing</p>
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
