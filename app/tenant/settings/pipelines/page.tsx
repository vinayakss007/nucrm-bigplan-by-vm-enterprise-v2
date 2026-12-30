/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Plus, Trash2, Save, Loader2, X, Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { confirmThen } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { useSettingsIdentity } from '@/components/tenant/settings/settings-identity';

const _DEFAULT_STAGES = [
  { id:'lead',        label:'Lead',        order:0, probability:10  },
  { id:'qualified',   label:'Qualified',   order:1, probability:30  },
  { id:'proposal',    label:'Proposal',    order:2, probability:60  },
  { id:'negotiation', label:'Negotiation', order:3, probability:80  },
  { id:'won',         label:'Won',         order:4, probability:100 },
  { id:'lost',        label:'Lost',        order:5, probability:0   },
];

interface Stage {
  id: string;
  label: string;
  order: number;
  probability: number;
}

interface Pipeline {
  id: string;
  name: string;
  is_default?: boolean;
  stages: Stage[];
}

const PIPELINES_QUERY = ['tenant', 'pipelines'] as const;

export default function PipelinesSettingsPage() {
  const queryClient = useQueryClient();
  // #5021: POST, PATCH and DELETE on /api/tenant/pipelines all answer 403 unless the caller is an admin.
  // Treat the user as able until /me has answered so an admin never sees the controls flash away.
  const { isAdmin, ready: identityReady } = useSettingsIdentity();
  const canManage = !identityReady || isAdmin;
  const [selected, setSelected] = useState<Pipeline|null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // #1328: list via TanStack Query (was raw fetch + useEffect).
  //
  // #2872: `if (error) toast.error(...)` in the render body was the whole failure channel — one
  // four-second toast, re-fired on every re-render, over a left column that simply stopped listing
  // pipelines. `load()` invalidates PIPELINES_QUERY from all three write handlers (create, save,
  // delete), so a refused revalidation is this page's ordinary state immediately after the
  // operator pressed the button, and TanStack keeps `data` through it: kept rows plus an error
  // flag. That pair is a "last read", not an outage — and the stage editor is seeded from the same
  // kept rows, so a pipeline that was just deleted off the server can still be open on the right.
  const { data, isLoading: loading, error, refetch } = useApiQuery<{ data?: Pipeline[] }>(
    PIPELINES_QUERY,
    '/api/tenant/pipelines',
  );
  const pipelines: Pipeline[] = useMemo(() => data?.data ?? [], [data]);
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  // Auto-select the first pipeline once loaded (preserves original behavior).
  useEffect(() => {
    if (!selected && pipelines.length) setSelected(pipelines[0] ?? null);
  }, [pipelines, selected]);

  const load = () => queryClient.invalidateQueries({ queryKey: PIPELINES_QUERY });

  const createMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/tenant/pipelines', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ name: newName }) });
    },
    onSuccess: () => { toast.success('Pipeline created'); setCreating(false); setNewName(''); load(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to create pipeline'),
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!selected) return;
      // Locally-added stages carry a `stage_<ts>` placeholder id; the API
      // reconciles by real id, so new rows are sent without one.
      const stages = selected.stages.map((s) =>
        s.id.startsWith('stage_')
          ? { label: s.label, order: s.order }
          : { id: s.id, label: s.label, order: s.order },
      );
      await fetchJsonOrThrow(`/api/tenant/pipelines/${selected.id}`, { method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ name: selected.name, stages }) });
    },
    onSuccess: () => { toast.success('Pipeline saved'); load(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to save pipeline'),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/pipelines/${id}`, { method:'DELETE' });
    },
    onSuccess: () => { toast.success('Deleted'); load(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete pipeline'),
  });

  const saving = createMutation.isPending || saveMutation.isPending;

  // The editor is seeded from the list, so compare against the server's copy
  // to know whether switching pipelines would throw work away.
  const serverCopy = selected ? pipelines.find((p) => p.id === selected.id) : undefined;
  const dirty = Boolean(selected && serverCopy && JSON.stringify(selected) !== JSON.stringify(serverCopy));

  const selectPipeline = async (p: Pipeline) => {
    if (dirty && selected) {
      await confirmThen(`Discard unsaved changes to "${selected.name}"?`, () => { setSelected(p); });
      return;
    }
    setSelected(p);
  };

  const moveStage = (idx: number, dir: -1 | 1) => {
    if (!selected) return;
    const j = idx + dir;
    if (j < 0 || j >= selected.stages.length) return;
    const stages = [...selected.stages];
    [stages[idx], stages[j]] = [stages[j]!, stages[idx]!];
    setSelected({ ...selected, stages: stages.map((s, i) => ({ ...s, order: i })) });
  };

  const createPipeline = () => {
    if (!newName.trim()) return;
    createMutation.mutate();
  };

  const savePipeline = () => {
    if (!selected) return;
    saveMutation.mutate();
  };

  const deletePipeline = async (id: string) => {
    const pipeline = selected?.id === id ? selected : pipelines?.find(p => p.id === id);
    await confirmThen(`Delete pipeline "${pipeline?.name || 'this pipeline'}"?`, async () => {
      deleteMutation.mutate(id);
    });
  };

  const addStage = () => {
    if (!selected) return;
    const stages = [...(selected.stages ?? [])];
    stages.push({ id: `stage_${Date.now()}`, label: 'New Stage', order: stages.length, probability: 50 });
    setSelected({ ...selected, stages });
  };

  const removeStage = (idx: number) => {
    if (!selected) return;
    const stages = selected.stages.filter((_: Stage, i: number) => i !== idx)
      .map((s: Stage, i: number) => ({ ...s, order: i }));
    setSelected({ ...selected, stages });
  };

  const updateStage = (idx: number, field: string, val: unknown) => {
    if (!selected) return;
    const stages = selected.stages.map((s: Stage, i: number) =>
      i === idx ? { ...s, [field]: field === 'probability' ? parseInt(String(val))||0 : val } : s
    );
    setSelected({ ...selected, stages });
  };

  if (loading) return <div className="space-y-3">{[...Array(3)].map((_,i)=><div key={i} className="h-16 bg-muted rounded-xl animate-pulse"/>)}</div>;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Deal Pipelines</h1>
          <p className="text-sm text-muted-foreground">Customise the stages deals move through in your organisation</p>
        </div>
        {canManage && (
          <button onClick={() => setCreating(true)} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
            <Plus className="w-4 h-4"/>New Pipeline
          </button>
        )}
      </div>

      {canManage && creating && (
        <div className="rounded-xl border border-border bg-card p-4 flex gap-3">
          <input value={newName} onChange={e=>setNewName(e.target.value)} placeholder="Pipeline name" className={inp + " flex-1"} autoFocus
            onKeyDown={e=>{ if(e.key==='Enter') createPipeline(); if(e.key==='Escape') setCreating(false); }} />
          <button onClick={createPipeline} aria-label="Create pipeline" disabled={saving||!newName.trim()} className="px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold disabled:opacity-50">
            {saving ? <Loader2 className="w-4 h-4 animate-spin"/> : <Check className="w-4 h-4"/>}
          </button>
          <button onClick={()=>setCreating(false)} aria-label="Cancel" className="p-2 rounded-xl hover:bg-accent"><X className="w-4 h-4"/></button>
        </div>
      )}

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the pipelines below are the last read: ${reason}. One you just created, saved or deleted may be listed out of date — and so may the stages open on the right.`}
          onRetry={refetch}
        />
      )}

      {failed ? (
        <InlineErrorState message={`Failed to load pipelines: ${reason}`} onRetry={refetch} />
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-5">
        {/* Pipeline list */}
        <div className="space-y-2">
          {!pipelines.length ? (
            <div className="py-8 text-center border border-dashed border-border rounded-xl">
              <p className="text-sm font-medium">No pipelines yet</p>
              <p className="text-xs text-muted-foreground mt-1">Add one to define the stages deals move through</p>
            </div>
          ) : pipelines.map(p => (
            <button key={p.id} onClick={()=>void selectPipeline(p)}
              className={cn('w-full text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors',
                selected?.id===p.id ? 'bg-violet-100 dark:bg-violet-950/40 text-violet-700 dark:text-violet-400' : 'hover:bg-accent text-muted-foreground')}>
              {p.name}
              {p.is_default && <span className="ml-1.5 text-[11px] font-bold text-muted-foreground">default</span>}
            </button>
          ))}
        </div>

        {/* Stage editor */}
        {selected && (
          <div className="admin-card p-5 space-y-4">
            <div className="flex items-center gap-3">
              <input value={selected.name} onChange={e=>setSelected({...selected,name:e.target.value})}
                className={inp + " flex-1 font-medium"} placeholder="Pipeline name" disabled={!canManage} />
              {canManage && !selected.is_default && (
                <button onClick={()=>deletePipeline(selected.id)} aria-label="Delete pipeline" className="p-2 rounded-lg hover:bg-red-50 hover:text-red-500 text-muted-foreground">
                  <Trash2 className="w-4 h-4"/>
                </button>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-3">
                <p className="text-sm font-semibold">Stages</p>
                {canManage && (
                  <button onClick={addStage} className="text-xs text-violet-600 font-medium flex items-center gap-1">
                    <Plus className="w-3 h-3"/>Add stage
                  </button>
                )}
              </div>
              <div className="space-y-2">
                {(selected.stages ?? []).map((stage: Stage, i: number) => (
                  <div key={stage.id} className="flex items-center gap-3">
                    {canManage && <div className="flex flex-col shrink-0">
                      <button onClick={() => moveStage(i, -1)} disabled={i === 0} aria-label={`Move ${stage.label} up`}
                        className="text-muted-foreground hover:text-foreground disabled:opacity-20 text-[10px] leading-none">▲</button>
                      <button onClick={() => moveStage(i, 1)} disabled={i === (selected.stages ?? []).length - 1} aria-label={`Move ${stage.label} down`}
                        className="text-muted-foreground hover:text-foreground disabled:opacity-20 text-[10px] leading-none">▼</button>
                    </div>}
                    <input value={stage.label} onChange={e=>updateStage(i,'label',e.target.value)}
                      className={inp + " flex-1"} placeholder="Stage name" disabled={!canManage} />
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input type="number" min="0" max="100" value={stage.probability}
                        onChange={e=>updateStage(i,'probability',e.target.value)} disabled={!canManage}
                        className="w-16 px-2 py-2 rounded-lg border border-border bg-transparent text-sm text-right focus:outline-none focus:ring-2 focus:ring-violet-500"/>
                      <span className="text-xs text-muted-foreground">%</span>
                    </div>
                    {canManage && (
                      <button onClick={()=>removeStage(i)} disabled={(selected.stages??[]).length<=2} aria-label="Remove stage"
                        className="text-muted-foreground hover:text-red-500 disabled:opacity-30 shrink-0">
                        <X className="w-4 h-4"/>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {canManage && (
              <button onClick={savePipeline} disabled={saving}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                {saving ? <Loader2 className="w-4 h-4 animate-spin"/> : <Save className="w-4 h-4"/>}
                Save Pipeline
              </button>
            )}
          </div>
        )}
      </div>
      )}
    </div>
  );
}
