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
import { Check, Download, Settings, ChevronRight, Loader2, Puzzle, ShieldX } from 'lucide-react';
import { cn } from '@/lib/utils';
import toast from 'react-hot-toast';
import { confirmThen } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const CATEGORY_LABELS: Record<string,string> = {
  all:'All', utility:'Core Tools', automation:'Automation',
  messaging:'Messaging', integration:'Integrations', ai:'AI', analytics:'Analytics',
};
const CATEGORY_COLORS: Record<string,string> = {
  utility:'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  automation:'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400',
  messaging:'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  integration:'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  ai:'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  analytics:'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400',
};

interface ModuleData {
  id: string; name: string; description: string; icon: string;
  category: string; features: string[];
  pricing: Record<string, unknown>;
  status: 'active' | 'disabled' | 'available';
  settings: Record<string, unknown>;
  is_free: boolean; price_monthly: number;
  settings_schema?: { key: string; label: string; required?: boolean; type?: string; placeholder?: string; help?: string; options?: { value: string; label: string }[] }[];
}

const MODULES_QUERY = ['tenant', 'modules'] as const;

export default function ModulesPage() {
  const queryClient = useQueryClient();
  const [category, setCategory]   = useState('all');
  const [selected, setSelected]   = useState<ModuleData | null>(null);
  const [settingsForm, setSettingsForm] = useState<Record<string,string>>({});

  // #1328: list via TanStack Query (was raw fetch + useEffect).
  const { data, isLoading: loading, error: modulesError, refetch: refetchModules } = useApiQuery<{ data?: ModuleData[] }>(
    MODULES_QUERY,
    '/api/tenant/modules',
  );
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(['tenant', 'me'], '/api/tenant/me');
  const modules: ModuleData[] = data?.data ?? [];
  const load = () => queryClient.invalidateQueries({ queryKey: MODULES_QUERY });

  // #2872: `modulesError` alone cannot tell "this read never answered" from "this read
  // answered and the refresh was refused", and TanStack Query keeps `data` — the RAW
  // payload, unwrapped only on the line above — straight through the second
  // (lib/query/client.tsx:37-44: `apiFetcher` throws `Request failed (<code>)`, and the
  // shared client runs `retry: 2`, `staleTime: 30_000`). The refused refresh is not
  // exotic here: all three writes below finish in `load()` → `invalidateQueries` on
  // MODULES_QUERY, the exact key this read lives under, so the ordinary screen after an
  // install or a disable is "kept cards + error flag set".
  // The base branched on the bare flag INSIDE `filtered.length === 0`, which got both
  // answers wrong: a last read that legitimately held nothing for the chosen category
  // printed the outage sentence ("Failed to load the modules for this category"), while
  // kept cards with the flag set fell past every arm and said nothing about the refusal.
  // `modulesFailed` is the read that never answered; `modulesStale` is the last read,
  // kept on screen with the cost of the refusal attached to it.
  const modulesFailed = Boolean(modulesError) && !data;
  const modulesStale = Boolean(modulesError) && Boolean(data);
  const modulesReason = modulesError?.message || 'no response from the server';

  const filtered = category === 'all' ? modules : modules.filter(m => m.category === category);

  // #2872 / epic rule #1 — what these three writes cost, read off the code they run,
  // which is what decides where each one is gated:
  //   POST (app/api/tenant/modules/route.ts:33-46) takes ONE `module_id` from the body
  //   (:38-40) and never accepts the whole tenant map, so a toggle here cannot silently
  //   remove modules nobody touched. It does re-read server state before writing:
  //   ModuleRegistry.install (lib/modules/registry.ts:326-370) runs checkPlanGate
  //   (:295-322) against the tenant's plan and the DB-stored pricing and refuses with
  //   `Module not available on your … plan` — a precondition, but one about entitlement,
  //   not about the picture on this screen. Its onConflictDoUpdate (:352-360) then sets
  //   `settings` to the body's map verbatim, and the body is `settingsForm` seeded from
  //   THIS read (see `openModule` below).
  //   PATCH (route.ts:48-65) dispatches on `action` for the same single `module_id`:
  //   `disable` (:57 → registry.ts:372-376) and `update_settings` (:58 → registry.ts:
  //   392-400) enforce NO precondition and re-read nothing — an unconditional UPDATE of
  //   the (tenantId, moduleId) row, with `settings` replaced wholesale by whatever the
  //   page sends.
  //   Concurrency for the owner: this path has no optimistic-concurrency guard at all,
  //   not even the kind two merged slices found inert — `expectedUpdatedAt`/`_updated_at`
  //   is not read anywhere in route.ts or registry.ts, and no client on this page sends
  //   it, so there is nothing for a guard to compare. GET already hands back
  //   `installed_at` (route.ts:25) and this page ignores it; threading it through the
  //   PATCH body would give the row a version to check.
  // Blast radius, which is why the copy says "every user": the row these writes flip is
  // the one the whole workspace is gated on — lib/auth/middleware.ts:430
  // (requireModule → ModuleRegistry.hasModule, registry.ts:268-274),
  // lib/modules/client-gate.tsx:139,173 and components/tenant/layout/sidebar.tsx:171 all
  // read `status === 'active'` for the tenant, from this same URL.
  // So: all three controls are blocked on `modulesFailed` and stay clickable on
  // `modulesStale`. Blocking the disable over a kept read would refuse the one action
  // the operator came for while the write it prevents is addressed by the card they
  // clicked; instead the refusal is said out loud twice — above the cards, and again
  // inside the modal where the map actually goes out.
  const installMutation = useMutation({
    mutationFn: async (mod: ModuleData) => {
      await fetchJsonOrThrow('/api/tenant/modules', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ module_id: mod.id, settings: settingsForm }),
      });
      return mod;
    },
    onSuccess: (mod) => { toast.success(`${mod.name} installed`); load(); setSelected(null); },
    onError: (e: Error) => toast.error(e.message),
  });
  const installing = installMutation.isPending ? (installMutation.variables?.id ?? null) : null;
  const install = (mod: ModuleData) => installMutation.mutate(mod);

  const disableMutation = useMutation({
    mutationFn: async (mod: ModuleData) => {
      await fetchJsonOrThrow('/api/tenant/modules', {
        method: 'PATCH', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ module_id: mod.id, action: 'disable' }),
      });
      return mod;
    },
    onSuccess: (mod) => { toast.success(`${mod.name} disabled`); load(); setSelected(null); },
    onError: (e: Error) => toast.error(e.message || 'Failed to disable module'),
  });
  const disable = async (mod: ModuleData) => {
    await confirmThen(`Disable "${mod.name}"? Related data may be affected.`, async () => {
      disableMutation.mutate(mod);
    });
  };

  const saveSettingsMutation = useMutation({
    mutationFn: async (mod: ModuleData) => {
      await fetchJsonOrThrow('/api/tenant/modules', {
        method: 'PATCH', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ module_id: mod.id, action: 'update_settings', settings: settingsForm }),
      });
    },
    onSuccess: () => { toast.success('Settings saved'); load(); setSelected(null); },
    onError: (e: Error) => toast.error(e.message || 'Failed to save'),
  });
  const saving = saveSettingsMutation.isPending;
  const saveSettings = (mod: ModuleData) => saveSettingsMutation.mutate(mod);

  // Open modal and pre-fill settings
  const openModule = (mod: ModuleData) => {
    setSelected(mod);
    setSettingsForm((mod.settings ?? {}) as Record<string, string>);
  };

  // #5021: /api/tenant/modules answers 403 to non-admins; show the gate instead.
  if (meLoading) return <div className="flex items-center justify-center h-64"><div className="w-6 h-6 border-2 border-violet-500 border-t-transparent rounded-full animate-spin" /></div>;
  if (!meData?.is_admin) return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only administrators can install or disable modules.</p>
    </div>
  );

  return (
    <div className="max-w-6xl space-y-6 animate-fade-in">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold">Modules</h1>
        <p className="text-muted-foreground text-sm mt-0.5">Extend NuCRM with powerful add-ons — WhatsApp, AI, Forms, Email sync, and more.</p>
      </div>

      {/* Category filter */}
      <div className="flex gap-2 flex-wrap">
        {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
          <button key={k} onClick={() => setCategory(k)}
            className={cn('px-3.5 py-1.5 rounded-full text-sm font-medium transition-colors',
              category === k
                ? 'bg-violet-600 text-white'
                : 'bg-muted text-muted-foreground hover:bg-accent')}>
            {label}
          </button>
        ))}
      </div>

      {/* Modules grid */}
      {/* #2872: the refused refresh sits ABOVE the cards it did not replace, and speaks
          for the one thing that is actually at stake on this page — the badge each card
          wears decides which button that card offers, and every user of this workspace
          is gated on the row this page writes. */}
      {modulesStale && (
        <InlineErrorState
          message={`Could not refresh, so the cards below and their Installed/Disabled badges are the last read: ${modulesReason}. A module someone installed, disabled or reconfigured since this was fetched is still shown the way it was, and pressing Install or Disable below switches that module for every user of this workspace from a badge the server has not confirmed.`}
          onRetry={() => void refetchModules()}
        />
      )}
      {/* #2872: per-read wait, not a union — there is one read here, and `loading` is
          true only until it answers for the first time, so it can never stand in for
          either arm below. The skeletons say nothing about the workspace's modules. */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[...Array(6)].map((_,i) => (
            <div key={i} className="h-52 rounded-2xl bg-muted animate-pulse" />
          ))}
        </div>
      ) : modulesFailed ? (
        // #2829 put an error in this branch and #2872 re-gated it: this arm now speaks
        // only for a read that never answered. The sentence it replaces — the claim that
        // the workspace has nothing in the chosen category, plus the invitation to pick
        // another — is a fact about which modules are switched on, and a read that failed
        // never established it. Nothing derived off `modules` renders here either: no
        // price, no "+N more features", no Installed badge, because the array this would
        // count is the absence of an answer.
        <InlineErrorState
          message={`Failed to load the modules for this workspace: ${modulesReason}. The grid shows nothing because this read never answered, which is not a statement about which modules are switched on — and with no cards to open, nothing here can be installed or disabled until it does.`}
          onRetry={() => void refetchModules()}
        />
      ) : filtered.length === 0 ? (
        <div className="py-20 text-center">
          <Puzzle className="w-12 h-12 text-muted-foreground/20 mx-auto mb-4" />
          <p className="text-sm font-medium text-muted-foreground">No modules in this category</p>
          <p className="text-xs text-muted-foreground/60 mt-1">Try selecting a different category</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map(mod => {
            const isActive = mod.status === 'active';
            const isDisabled = mod.status === 'disabled';
            return (
              <div key={mod.id}
                role="button"
                tabIndex={0}
                aria-label={`Open module: ${mod.name}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openModule(mod);
                  }
                }}
                onClick={() => openModule(mod)}
                className={cn(
                  'relative rounded-2xl border p-5 cursor-pointer transition-all hover:shadow-md',
                  isActive
                    ? 'border-violet-200 dark:border-violet-800 bg-violet-50/50 dark:bg-violet-950/20'
                    : 'border-border bg-card hover:border-violet-200 dark:hover:border-violet-700'
                )}>
                {isActive && (
                  <div className="absolute top-3 right-3 flex items-center gap-1 text-[11px] font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/30 dark:text-emerald-400 px-2 py-0.5 rounded-full">
                    <Check className="w-3 h-3" />Installed
                  </div>
                )}
                {isDisabled && (
                  <div className="absolute top-3 right-3 text-[11px] font-bold text-muted-foreground bg-muted px-2 py-0.5 rounded-full">Disabled</div>
                )}
                <div className="flex items-start gap-3 mb-3">
                  <span className="text-3xl">{mod.icon}</span>
                  <div>
                    <h3 className="font-semibold text-sm">{mod.name}</h3>
                    <span className={cn('text-[11px] font-medium px-1.5 py-0.5 rounded', CATEGORY_COLORS[mod.category] ?? '')}>
                      {CATEGORY_LABELS[mod.category] ?? mod.category}
                    </span>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground line-clamp-2 mb-3">{mod.description}</p>
                <ul className="space-y-1">
                  {(mod.features ?? []).slice(0, 3).map(f => (
                    <li key={f} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Check className="w-3 h-3 text-emerald-500 shrink-0" />{f}
                    </li>
                  ))}
                  {(mod.features ?? []).length > 3 && (
                    <li className="text-xs text-violet-600 font-medium">+{(mod.features ?? []).length - 3} more features</li>
                  )}
                </ul>
                <div className="mt-4 flex items-center justify-between">
                  <span className="text-sm font-bold">
                    {mod.is_free || mod.price_monthly === 0 ? (
                      <span className="text-emerald-600">Free</span>
                    ) : (
                      <span>${mod.price_monthly}<span className="text-muted-foreground font-normal text-xs">/mo</span></span>
                    )}
                  </span>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Module detail modal */}
      {selected && (
        <Dialog open={!!selected} onOpenChange={(open) => { if (!open) setSelected(null); }}>
          <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto p-0 gap-0">
            <DialogHeader className="sticky top-0 bg-card border-b border-border p-5">
              <div className="flex items-center gap-3">
                <span className="text-3xl">{selected.icon}</span>
                <div>
                  <DialogTitle className="font-bold">{selected.name}</DialogTitle>
                  <span className={cn('text-[11px] font-medium px-1.5 py-0.5 rounded', CATEGORY_COLORS[selected.category] ?? '')}>
                    {CATEGORY_LABELS[selected.category]}
                  </span>
                </div>
              </div>
            </DialogHeader>

            <div className="p-5 space-y-5">
              <p className="text-sm text-muted-foreground">{selected.description}</p>

              <div>
                <h4 className="text-sm font-semibold mb-2">Features included</h4>
                <ul className="grid grid-cols-2 gap-1.5">
                  {selected.features.map(f => (
                    <li key={f} className="flex items-center gap-1.5 text-sm">
                      <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />{f}
                    </li>
                  ))}
                </ul>
              </div>

              {/* Settings form */}
              {selected.settings_schema && selected.settings_schema.length > 0 && (
                <div>
                  <h4 className="text-sm font-semibold mb-3">Configuration</h4>
                  <div className="space-y-3">
                    {selected.settings_schema.map((field) => (
                      <div key={field.key}>
                        <label htmlFor={`modules-cfg-${field.key}`} className="block text-xs font-medium text-muted-foreground mb-1">
                          {field.label}{field.required && <span className="text-red-500 ml-0.5">*</span>}
                        </label>
                        {field.type === 'select' ? (
                          <select id={`modules-cfg-${field.key}`} value={settingsForm[field.key] ?? ''} onChange={e => setSettingsForm(p => ({...p, [field.key]: e.target.value}))}
                            className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500">
                            <option value="">Select...</option>
                            {field.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                        ) : (
                          <input id={`modules-cfg-${field.key}`} type={field.type === 'password' ? 'password' : 'text'}
                            value={settingsForm[field.key] ?? ''}
                            onChange={e => setSettingsForm(p => ({...p, [field.key]: e.target.value}))}
                            placeholder={field.placeholder ?? ''}
                            className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500"
                          />
                        )}
                        {field.help && <p className="text-[11px] text-muted-foreground mt-1">{field.help}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Pricing */}
              <div className="bg-muted/50 rounded-xl p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Price</span>
                  <span className="text-lg font-bold">
                    {selected.is_free || selected.price_monthly === 0
                      ? <span className="text-emerald-600">Free</span>
                      : <>${selected.price_monthly}<span className="text-sm font-normal text-muted-foreground">/month</span></>
                    }
                  </span>
                </div>
                {!selected.is_free && selected.price_monthly > 0 && (
                  <p className="text-xs text-muted-foreground mt-1">Added to your monthly subscription</p>
                )}
              </div>

              {/* Actions */}
              {/* #2872 / rule #1: the banner above the cards is three sections away from
                  the button that actually writes, so the cost is repeated here, in the
                  words that fit this dialog: the badge deciding which button appears and
                  the configuration in the fields above both come from the read the
                  refresh could not replace, and the body this dialog sends is that older
                  copy of the map (see the audit above `installMutation`). */}
              {modulesStale && (
                <p className="text-[11px] text-muted-foreground">
                  This card is the last read ({modulesReason}). The status that picked which of these
                  two buttons you get is the one this page last read, not the one the server holds, and
                  Save Settings or Install sends the configuration in the fields above over what this
                  module has stored now — switching it on or off changes it for every user of this
                  workspace.
                </p>
              )}
              <div className="flex gap-3">
                {selected.status === 'active' ? (
                  <>
                    {selected.settings_schema && selected.settings_schema.length > 0 && (
                      <button onClick={() => saveSettings(selected)} disabled={saving || modulesFailed}
                        className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Settings className="w-4 h-4" />}
                        Save Settings
                      </button>
                    )}
                    <button onClick={() => disable(selected)} disabled={modulesFailed}
                      className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent text-muted-foreground disabled:opacity-50">
                      Disable
                    </button>
                  </>
                ) : (
                  <button onClick={() => install(selected)} disabled={installing === selected.id || modulesFailed}
                    className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                    {installing === selected.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    {installing === selected.id ? 'Installing...' : selected.status === 'disabled' ? 'Re-enable' : 'Install Module'}
                  </button>
                )}
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
