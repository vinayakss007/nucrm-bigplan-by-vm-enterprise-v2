/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useCallback, useRef, useId } from 'react';
import { X, Save, Loader2, Shield, Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useFocusTrap, useFocusRestore, useEscapeKey } from '@/lib/a11y';
import toast from 'react-hot-toast';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';

interface ModuleFeature {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  features: string[];
  status: string;
  forceEnabled: boolean;
  enabledFeatures: string[];
  planAllowed: boolean;
  installedAt: string | null;
}

interface TenantFeaturesPanelProps {
  tenantId: string;
  tenantName: string;
  plan: string;
  onClose: () => void;
}

export default function TenantFeaturesPanel({ tenantId, tenantName, plan, onClose }: TenantFeaturesPanelProps) {
  // #4488: dialog semantics + focus trap + Escape (roles-page trio).
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);

  const [modules, setModules] = useState<ModuleFeature[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, string[]>>({});

  const load = useCallback(async (signal?: AbortSignal) => {
    const result = await fetchJsonSafe<{ data?: ModuleFeature[] }>(
      `/api/superadmin/tenants/${tenantId}/modules`, { signal });
    if (result.status === 'aborted') return;
    if (result.status === 'ok') {
      const mods = (result.data.data || []).filter((m: ModuleFeature) => m.features?.length > 0 && m.status === 'active');
      setModules(mods);
      const init: Record<string, string[]> = {};
      mods.forEach((m: ModuleFeature) => { init[m.id] = m.enabledFeatures || []; });
      setOverrides(init);
      setLoadError(false);
    } else {
      // Keep the last good list on screen — "no active modules" is a claim
      // about the tenant, not about whether the request succeeded.
      setLoadError(true);
      toast.error(result.message || 'Failed to load tenant modules');
    }
    setLoading(false);
  }, [tenantId]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const toggleFeature = (moduleId: string, feature: string) => {
    setOverrides(prev => {
      const current = prev[moduleId] || [];
      const updated = current.includes(feature)
        ? current.filter(f => f !== feature)
        : [...current, feature];
      return { ...prev, [moduleId]: updated };
    });
  };

  const saveModule = async (moduleId: string) => {
    setSaving(moduleId);
    try {
      // #3408: canonical client throws on a refused save with the server's message.
      await fetchJsonOrThrow(`/api/superadmin/tenants/${tenantId}/modules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          module_id: moduleId,
          action: 'update_features',
          features: overrides[moduleId] || [],
        }),
      });
      toast.success('Features updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update features');
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.8)' }}>
      {/* #4488: dialog semantics + focus trap + Escape */}
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 shadow-2xl" style={{ background: 'hsl(222,28%,9%)' }}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div className="flex items-center gap-3">
            <Shield className="w-5 h-5 text-violet-400" />
            <div>
              <p id={titleId} className="text-sm font-bold text-white">{tenantName}</p>
              <p className="text-xs text-white/30">Plan: {plan} · Feature Overrides</p>
            </div>
          </div>
          <button onClick={close} aria-label="Close feature overrides dialog" className="text-white/30 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        {loadError && (
          <div role="alert" className="mx-6 mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            Could not load tenant modules — an empty list here would be a lie.
          </div>
        )}

        {loading ? (
          <div className="py-16 text-center">
            <Loader2 className="w-6 h-6 text-white/20 mx-auto animate-spin" />
            <p className="text-xs text-white/30 mt-2">Loading modules…</p>
          </div>
        ) : modules.length === 0 ? (
          <div className="py-16 text-center" role={loadError ? 'alert' : undefined}>
            <Shield className="w-10 h-10 text-white/10 mx-auto mb-3" />
            <p className="text-xs text-white/30">
              {loadError
                ? 'Tenant modules could not be loaded.'
                : 'No active modules with configurable features'}
            </p>
          </div>
        ) : (
          <div className="p-6 space-y-4">
            {modules.map(m => {
              const current = overrides[m.id] || [];
              const isSaving = saving === m.id;
              return (
                <div key={m.id} className="rounded-xl border border-white/10 bg-white/[0.02] overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-3 border-b border-white/5">
                    <div className="flex items-center gap-2">
                      <span className="text-lg">{m.icon}</span>
                      <div>
                        <p className="text-sm font-semibold text-white">{m.name}</p>
                        <p className="text-[10px] text-white/30">{m.features.length} features · {current.length} enabled</p>
                      </div>
                    </div>
                    <button onClick={() => saveModule(m.id)} disabled={isSaving}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold disabled:opacity-50 transition-colors">
                      {isSaving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                      {isSaving ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {m.features.map(feat => {
                      const enabled = current.includes(feat);
                      const isDefault = m.enabledFeatures.includes(feat);
                      const isOverridden = enabled !== isDefault;
                      return (
                        <button key={feat} onClick={() => toggleFeature(m.id, feat)}
                          className={cn(
                            'flex items-center gap-2 px-3 py-2 rounded-lg border text-left transition-colors text-xs',
                            enabled
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                              : 'border-white/5 text-white/40 hover:border-white/20'
                          )}>
                          <div className={cn(
                            'w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 transition-colors',
                            enabled ? 'border-emerald-500 bg-emerald-500' : 'border-white/20'
                          )}>
                            {enabled && <Check className="w-2.5 h-2.5 text-white" />}
                          </div>
                          <span className="flex-1 truncate">{feat}</span>
                          {isOverridden && (
                            <span className="text-[10px] px-1 py-0.5 rounded bg-violet-500/20 text-violet-400 font-bold uppercase shrink-0">
                              Override
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex justify-end px-6 py-4 border-t border-white/10">
          <button onClick={onClose}
            className="px-4 py-2 rounded-xl border border-white/10 text-xs text-white/50 hover:text-white">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
