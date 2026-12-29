/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useCallback, useRef, useEffect } from 'react';
import { useEscapeKey, useFocusTrap, useFocusRestore, useId } from '@/lib/a11y';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Plus, Map, X, Loader2, Trash2 } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';
import toast from 'react-hot-toast';
import { useSettingsIdentity } from '@/components/tenant/settings/settings-identity';

const TERRITORY_TYPES = ['geographic', 'vertical', 'custom'] as const;

const typeColors: Record<string, string> = {
  geographic: 'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400',
  vertical: 'bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-400',
  custom: 'bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-400',
};

interface Territory {
  id: string;
  name: string;
  type: string;
  parentId: string | null;
  geoConfig: Record<string, unknown>;
  children?: Territory[];
  createdAt: string;
}

const TERRITORIES_QUERY = ['tenant', 'territories'] as const;

export default function TerritoriesPage() {
  const queryClient = useQueryClient();
  // #5021: every write on this route needs settings.manage; hide the controls instead of 403ing after the click.
  const { can, ready } = useSettingsIdentity();
  const canManage = !ready || can('settings.manage');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Territory | null>(null);
  const [form, setForm] = useState({
    name: '',
    type: 'geographic' as string,
    parentId: '' as string,
    geoConfig: '{}',
  });

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  const flattenTree = (nodes: Territory[], depth = 0): Array<Territory & { depth: number }> => {
    const result: Array<Territory & { depth: number }> = [];
    for (const node of nodes) {
      result.push({ ...node, depth });
      if (node.children?.length) {
        result.push(...flattenTree(node.children, depth + 1));
      }
    }
    return result;
  };

  // #1328: list via TanStack Query (was raw fetch + useEffect).
  //
  // #2852: `if (error) toast.error(...)` sat in the render body, so the failure was
  // re-announced on every re-render, and the page still answered the refusal with
  // "No territories" + an "Add Territory" button — a tenant with a territory tree is
  // invited to rebuild it. `data?.data ?? []` → `flattenTree` → length 0 is the same
  // answer for "none" and for "never read", and the #2829 screen cannot see a bare
  // "No territories" to begin with.
  const { data, isLoading: loading, error, refetch } = useApiQuery<{ data?: Territory[] }>(
    TERRITORIES_QUERY,
    '/api/tenant/territories',
  );
  const territories: Territory[] = data?.data ?? [];
  // #2872: #2852 gave this page an outage branch, and that branch is now the thing that misbehaves.
  // `reload()` invalidates TERRITORIES_QUERY after save and after delete, so the error that arrives is
  // usually a refused *refresh* of a tree that is still on screen — and branching on the bare flag
  // spent that moment replacing the tree with "Failed to load territories". Never-read and refused-
  // refresh are two different answers, and only the first one is allowed to hide the rows.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const reload = () => queryClient.invalidateQueries({ queryKey: TERRITORIES_QUERY });

  const allTerritories = flattenTree(territories);

  const openCreate = () => {
    setEditing(null);
    setForm({ name: '', type: 'geographic', parentId: '', geoConfig: '{}' });
    setShowModal(true);
  };

  const openEdit = (t: Territory) => {
    setEditing(t);
    setForm({
      name: t.name,
      type: t.type,
      parentId: t.parentId || '',
      geoConfig: JSON.stringify(t.geoConfig ?? {}, null, 2),
    });
    setShowModal(true);
  };

  const saveTerritory = useMutation({
    mutationFn: async (geoConfig: Record<string, unknown>) => {
      const payload = {
        ...(editing ? { id: editing.id } : {}),
        name: form.name,
        type: form.type,
        parentId: form.parentId || null,
        geoConfig,
      };
      await fetchJsonOrThrow('/api/tenant/territories', {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return Boolean(editing);
    },
    onSuccess: (wasEditing) => {
      toast.success(wasEditing ? 'Territory updated' : 'Territory created');
      setShowModal(false);
      reload();
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to save'),
  });
  const saving = saveTerritory.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    let geoConfig: Record<string, unknown>;
    try {
      geoConfig = JSON.parse(form.geoConfig);
    } catch {
      toast.error('Invalid JSON in geo config');
      return;
    }
    saveTerritory.mutate(geoConfig);
  };

  const deleteTerritory = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/territories?id=${id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Territory deleted'); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete'),
  });

  const del = async (id: string) => {
    await confirmThen('Delete this territory?', async () => {
      deleteTerritory.mutate(id);
    });
  };

  const findName = (id: string | null): string => {
    if (!id) return '-';
    const found = allTerritories.find(t => t.id === id);
    return found?.name || '-';
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Territories</h1>
          <p className="text-sm text-muted-foreground">Organize your sales regions and assign team members to specific territories</p>
        </div>
        {canManage && (
          <button onClick={openCreate}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
            <Plus className="w-4 h-4" />Add Territory
          </button>
        )}
      </div>
      {!canManage && (
        <p className="text-xs text-muted-foreground">View only. Changing territories needs the settings.manage permission.</p>
      )}

      {stale && (
        <InlineErrorState
          className="mb-1.5"
          message={`Could not refresh the territories, so the tree below is the last read: ${reason}`}
          onRetry={refetch}
        />
      )}
      {loading ? (
        [...Array(3)].map((_, i) => <div key={i} className="h-16 bg-muted rounded-2xl animate-pulse" />)
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load territories: ${reason}`}
          onRetry={refetch}
        />
      ) : allTerritories.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <Map className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No territories</p>
          <p className="text-sm text-muted-foreground mt-1">{canManage ? 'Create territories to organize your sales regions' : 'No territories have been set up yet'}</p>
          {canManage && (
            <button onClick={openCreate} className="mt-4 flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold mx-auto">
              <Plus className="w-4 h-4" />Add Territory
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {allTerritories.map(t => (
            <div key={t.id} className="admin-card p-4" style={{ marginLeft: `${t.depth * 24}px` }}>
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-blue-100 dark:bg-blue-950/40 flex items-center justify-center shrink-0">
                  <Map className="w-4 h-4 text-blue-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-sm">{t.name}</p>
                    <span className={cn('text-[11px] font-bold px-2 py-0.5 rounded-full', typeColors[t.type] || 'bg-muted text-muted-foreground')}>
                      {t.type}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                    <span>Parent: <strong>{findName(t.parentId)}</strong></span>
                  </div>
                </div>
                {canManage && <div className="flex items-center gap-2 shrink-0">
                  <button onClick={() => openEdit(t)} className="text-xs font-medium text-muted-foreground hover:text-violet-600 border border-border rounded-lg px-2.5 py-1 hover:border-violet-300 transition-colors">
                    Edit
                  </button>
                  <button onClick={() => del(t.id)} aria-label="Delete territory" className="text-muted-foreground hover:text-red-500">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create/Edit Modal */}
      {showModal && (
        <TerritoryModal
          editing={editing}
          form={form}
          setForm={setForm}
          submit={submit}
          saving={saving}
          failed={failed}
          stale={stale}
          reason={reason}
          refetch={refetch}
          allTerritories={allTerritories}
          inp={inp}
          onClose={() => setShowModal(false)}
        />
      )}
    </div>
  );
}


interface TerritoryForm { name: string; type: string; parentId: string; geoConfig: string }
interface TerritoryModalProps {
  editing: Territory | null;
  form: TerritoryForm;
  setForm: React.Dispatch<React.SetStateAction<TerritoryForm>>;
  submit: (e: React.FormEvent) => void;
  saving: boolean;
  failed: boolean;
  stale: boolean;
  reason: string;
  refetch: () => void;
  allTerritories: Array<Territory & { depth: number }>;
  inp: string;
  onClose: () => void;
}

// Create/Edit dialog. Extracted so useFocusRestore captures the trigger on
// mount and restores it on close (#4198). dialog semantics + keyboard a11y (#4103).
function TerritoryModal({
  editing, form, setForm, submit, saving, failed, stale, reason, refetch, allTerritories, inp, onClose,
}: TerritoryModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId('territory-dialog');
  const restoreFocus = useFocusRestore(dialogRef);

  // one close handler for Escape, X and Cancel
  const close = useCallback(() => {
    onClose();
    restoreFocus();
  }, [onClose, restoreFocus]);

  useEscapeKey(close);
  useFocusTrap(dialogRef);
  // restore focus on any close path, including submit-success unmount
  useEffect(() => () => restoreFocus(), [restoreFocus]);

  return (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="bg-card border border-border rounded-2xl p-6 w-full max-w-lg mx-4 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 id={titleId} className="font-semibold text-lg">{editing ? 'Edit Territory' : 'New Territory'}</h3>
              <button onClick={close} aria-label="Close dialog"><X className="w-4 h-4 text-muted-foreground" /></button>
            </div>
            <form onSubmit={submit} className="space-y-4">
              <div>
                <label htmlFor="ter-name" className="block text-xs font-medium text-muted-foreground mb-1">Name *</label>
                <input id="ter-name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required className={inp} placeholder="e.g. North America" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ter-type" className="block text-xs font-medium text-muted-foreground mb-1">Type *</label>
                  <select id="ter-type" value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value }))} className={inp}>
                    {TERRITORY_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="ter-parent" className="block text-xs font-medium text-muted-foreground mb-1">Parent</label>
                  {/* The tree this picker reads is the same read the page just failed. Offered empty, it
                      silently files every new territory as a root — "no parent" and "never read" look
                      identical to whoever is typing the name. (#2872) */}
                  {failed ? (
                    <InlineErrorState
                      message={`The territory tree could not be read (${reason}), so there is no parent to pick from.`}
                      onRetry={refetch}
                    />
                  ) : (
                    <>
                      {stale && (
                        <p className="text-xs text-amber-700 dark:text-amber-400 mb-1">
                          The refresh failed, so these options are the last read: {reason}
                        </p>
                      )}
                      <select id="ter-parent" value={form.parentId} onChange={e => setForm(f => ({ ...f, parentId: e.target.value }))} className={inp}>
                        <option value="">None (root)</option>
                        {allTerritories
                          .filter(t => t.id !== editing?.id)
                          // A descendant would create a cycle the tree cannot render.
                          .filter(t => {
                            if (!editing?.id) return true;
                            let cursor: string | null = t.parentId;
                            const seen = new Set<string>();
                            while (cursor && !seen.has(cursor)) {
                              if (cursor === editing.id) return false;
                              seen.add(cursor);
                              cursor = allTerritories.find(x => x.id === cursor)?.parentId ?? null;
                            }
                            return true;
                          })
                          .map(t => <option key={t.id} value={t.id}>{'  '.repeat(t.depth)}{t.name}</option>)}
                      </select>
                      {allTerritories.length === 0 && (
                        <p className="text-xs text-muted-foreground mt-1">No territories saved yet — the list read back empty.</p>
                      )}
                    </>
                  )}
                </div>
              </div>
              <div>
                <label htmlFor="ter-geo-config-json" className="block text-xs font-medium text-muted-foreground mb-1">Geo Config (JSON)</label>
                <textarea id="ter-geo-config-json" rows={5} value={form.geoConfig} onChange={e => setForm(f => ({ ...f, geoConfig: e.target.value }))} className={cn(inp, 'font-mono text-xs')} placeholder="{}" />
              </div>
              <div className="flex gap-2 justify-end pt-2">
                <button type="button" onClick={close} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
                <button type="submit" disabled={saving || !form.name}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {editing ? 'Update' : 'Create'}
                </button>
              </div>
            </form>
          </div>
        </div>
  );
}
