/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { ArrowLeft, Zap, ToggleRight, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import toast from 'react-hot-toast';

const CAT_COLORS: Record<string, string> = {
  utility: 'bg-white/5 text-white/40',
  automation: 'bg-violet-500/15 text-violet-400',
  messaging: 'bg-emerald-500/15 text-emerald-400',
  integration: 'bg-blue-500/15 text-blue-400',
  ai: 'bg-amber-500/15 text-amber-400',
  analytics: 'bg-orange-500/15 text-orange-400',
};

interface ModuleData {
  id: string;
  status: string;
  planAllowed: boolean;
  name: string;
  icon?: string;
  description?: string;
  category?: string;
  features?: string[];
}

interface ModulesResponse {
  data?: ModuleData[];
  plan?: string;
}

export default function TenantModulesPage() {
  const params = useParams();
  const router = useRouter();
  const tenantId = params['id'] as string;
  const queryClient = useQueryClient();

  // #1328: TanStack Query replaces fetch + useEffect + useState.
  const queryKey = ['superadmin', 'tenant-modules', tenantId] as const;
  const { data, isLoading, error: modulesError, refetch } = useApiQuery<ModulesResponse>(
    queryKey,
    `/api/superadmin/tenants/${tenantId}/modules`,
    { enabled: !!tenantId },
  );

  const modules: ModuleData[] = data?.data ?? [];
  const loading = isLoading;
  // Three channels for this read (#2872). Before, a read that never answered fell through to an empty
  // grid and a header that read "Plan: free · 0/0 active" — an unread tenant reported as a bare one on
  // the page whose buttons install and disable modules.
  const failed = Boolean(modulesError) && !data;
  const stale = Boolean(modulesError) && Boolean(data);
  const reason = modulesError?.message || 'no response from the server';

  const toggleMutation = useMutation({
    mutationFn: async (mod: ModuleData) => {
      const action = mod.status === 'active' ? 'disable' : 'install';
      await fetchJsonOrThrow(`/api/superadmin/tenants/${tenantId}/modules`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ module_id: mod.id, action, force_enabled: !mod.planAllowed }),
      });
      return action;
    },
    onSuccess: (action) => {
      toast.success(action === 'install' ? 'Module enabled' : 'Module disabled');
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const toggling = toggleMutation.isPending ? (toggleMutation.variables?.id ?? null) : null;

  const toggleModule = (mod: ModuleData) => toggleMutation.mutate(mod);

  const totalEnabled = modules.filter(m => m.status === 'active').length;

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="flex items-center gap-3">
        <button onClick={() => router.push('/superadmin/tenants')} aria-label="Back to tenants"
          className="p-2 rounded-lg border border-white/10 text-white/40 hover:text-white hover:bg-white/5 transition-colors">
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div className="flex-1">
          <h1 className="text-lg font-bold text-white flex items-center gap-2">
            <Zap className="w-5 h-5 text-violet-400" />Tenant Modules
          </h1>
          <p className="text-xs text-white/40">
            Plan: <span className="capitalize font-semibold text-white/60">{data ? (data.plan ?? 'free') : '—'}</span> · {data ? `${totalEnabled}/${modules.length} active` : '—'}
          </p>
        </div>
        <button onClick={() => refetch()} aria-label="Refresh modules" className="p-2 rounded-lg border border-white/10 text-white/40 hover:text-white hover:bg-white/5 transition-colors">
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the modules below and their status badges are the last read: ${reason}. Toggling one acts on that older badge.`}
          onRetry={() => void refetch()}
        />
      )}

      {loading ? (
        Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-20 rounded-xl animate-pulse bg-white/5" />
        ))
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load this tenant's modules: ${reason}. The grid shows nothing because this read never answered — it is not a verdict that the tenant has no modules.`}
          onRetry={() => void refetch()}
        />
      ) : (
        <div className="space-y-2">
          {modules.map(mod => {
            const isActive = mod.status === 'active';
            const planBlocks = !mod.planAllowed && !isActive;
            return (
              <div key={mod.id} className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-4">
                <div className="flex items-start gap-3 flex-1">
                  <span className="text-lg mt-0.5">{mod.icon || '🔌'}</span>
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-white">{mod.name}</p>
                      <span className={cn('text-[10px] font-bold px-1.5 py-0.5 rounded-full capitalize', CAT_COLORS[mod.category ?? 'utility'] || CAT_COLORS['utility'])}>
                        {mod.category}
                      </span>
                    </div>
                    <p className="text-xs text-white/40 mt-0.5">{mod.description}</p>
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {mod.features?.slice(0, 4).map((f: string) => (
                        <span key={f} className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-white/30">{f}</span>
                      ))}
                      {mod.features && mod.features.length > 4 && (
                        <span className="text-[10px] text-white/20">+{mod.features.length - 4} more</span>
                      )}
                    </div>
                  </div>
                </div>
                <button onClick={() => toggleModule(mod)} disabled={toggling === mod.id}
                  className={cn('flex items-center gap-1 px-3 py-1.5 rounded-lg text-[10px] font-bold border transition-colors shrink-0 ml-3 disabled:opacity-50',
                    isActive
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20'
                      : planBlocks
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-400 hover:bg-amber-500/20'
                        : 'border-white/10 bg-white/5 text-white/30 hover:text-white'
                  )}>
                  {toggling === mod.id ? '...' : isActive ? <><ToggleRight className="w-3 h-3" /> Active</> : planBlocks ? 'Override On' : 'Install'}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
