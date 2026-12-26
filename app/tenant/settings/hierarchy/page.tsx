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
import { Plus, Building2, X, Loader2, Trash2, ShieldX } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import { cn } from '@/lib/utils';
import toast from 'react-hot-toast';

// Must match the API/DB enums (createHierarchySchema + tenant_hierarchy/hierarchy_permissions).
const RELATIONSHIP_TYPES = ['parent', 'division', 'franchise', 'branch'] as const;
const AVAILABLE_PERMISSIONS = ['view_data', 'manage_users', 'share_contacts', 'aggregate_reports'] as const;

const relationColors: Record<string, string> = {
  parent: 'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400',
  division: 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400',
  franchise: 'bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-400',
  branch: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400',
};

interface HierarchyEntry {
  id: string;
  parentTenantId: string;
  childTenantId: string;
  relationship: string;
  createdAt: string;
}

const HIERARCHY_QUERY = ['tenant', 'hierarchy'] as const;

export default function HierarchyPage() {
  const queryClient = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({
    childTenantId: '',
    relationship: 'division' as string,
    permissions: [] as string[],
  });

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // #1328: hierarchy via TanStack Query (was raw fetch + useEffect).
  const { data, isLoading: loading, error, refetch } = useApiQuery<{ data?: { children?: HierarchyEntry[]; parents?: HierarchyEntry[] } }>(
    HIERARCHY_QUERY,
    '/api/tenant/hierarchy',
  );
  const children: HierarchyEntry[] = data?.data?.children ?? [];
  const parents: HierarchyEntry[] = data?.data?.parents ?? [];
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(
    ['tenant', 'me'],
    '/api/tenant/me',
  );
  const isAdmin = meData?.is_admin ?? false;
  const reload = () => queryClient.invalidateQueries({ queryKey: HIERARCHY_QUERY });

  // #2872: the read bound neither `error` nor `refetch`, so the only sentence this page had was
  // "No hierarchy relationships" — and both its writes end in `reload()`, which invalidates
  // HIERARCHY_QUERY exactly. Create a link, or remove one, and TanStack hands the page back the
  // payload it already had when that revalidation is refused: the relationship just added is not
  // on screen, the one just removed still is, and the page reads its own emptiness back at the
  // operator as the tenant having none.
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const openCreate = () => {
    setForm({ childTenantId: '', relationship: 'division', permissions: [] });
    setShowModal(true);
  };

  const togglePermission = (perm: string) => {
    setForm(f => ({
      ...f,
      permissions: f.permissions.includes(perm)
        ? f.permissions.filter(p => p !== perm)
        : [...f.permissions, perm],
    }));
  };

  const createMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/tenant/hierarchy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ childTenantId: form.childTenantId, relationship: form.relationship, permissions: form.permissions }),
      });
    },
    onSuccess: () => { toast.success('Relationship created'); setShowModal(false); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to create'),
  });
  const saving = createMutation.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    createMutation.mutate();
  };

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/hierarchy?id=${id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Relationship removed'); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to remove relationship'),
  });

  const del = async (id: string) => {
    await confirmThen('Remove this hierarchy relationship?', async () => {
      deleteMutation.mutate(id);
    });
  };

  if (meLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!isAdmin) return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only administrators can manage tenant hierarchy.</p>
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Organization Hierarchy</h1>
          <p className="text-sm text-muted-foreground">Manage parent-child relationships between organizations</p>
        </div>
        <button onClick={openCreate}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
          <Plus className="w-4 h-4" />Add Relationship
        </button>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the relationships below are the last read: ${reason}. A link you just added or removed is not reflected here.`}
          onRetry={refetch}
        />
      )}
      {loading ? (
        [...Array(2)].map((_, i) => <div key={i} className="h-20 bg-muted rounded-2xl animate-pulse" />)
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load the organization hierarchy: ${reason}`}
          onRetry={refetch}
        />
      ) : children.length === 0 && parents.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <Building2 className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No hierarchy relationships</p>
          <p className="text-sm text-muted-foreground mt-1">Link child organizations to manage multi-tenant hierarchies</p>
          <button onClick={openCreate} className="mt-4 flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold mx-auto">
            <Plus className="w-4 h-4" />Add Relationship
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Children section */}
          {children.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-muted-foreground mb-3">Child Organizations</h2>
              <div className="space-y-2">
                {children.map(c => (
                  <div key={c.id} className="admin-card p-4">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-xl bg-green-100 dark:bg-green-950/40 flex items-center justify-center shrink-0">
                        <Building2 className="w-4 h-4 text-green-600" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-sm font-mono">{c.childTenantId}</p>
                          <span className={cn('text-[11px] font-bold px-2 py-0.5 rounded-full', relationColors[c.relationship] || 'bg-muted text-muted-foreground')}>
                            {c.relationship}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5">Added {new Date(c.createdAt).toLocaleDateString()}</p>
                      </div>
                      <button onClick={() => del(c.id)} aria-label="Delete hierarchy unit" className="text-muted-foreground hover:text-red-500 shrink-0">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Parents section */}
          {parents.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-muted-foreground mb-3">Parent Organizations</h2>
              <div className="space-y-2">
                {parents.map(p => (
                  <div key={p.id} className="admin-card p-4">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-xl bg-blue-100 dark:bg-blue-950/40 flex items-center justify-center shrink-0">
                        <Building2 className="w-4 h-4 text-blue-600" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-sm font-mono">{p.parentTenantId}</p>
                          <span className={cn('text-[11px] font-bold px-2 py-0.5 rounded-full', relationColors[p.relationship] || 'bg-muted text-muted-foreground')}>
                            {p.relationship}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5">Since {new Date(p.createdAt).toLocaleDateString()}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Add Relationship Modal */}
      {showModal && (
        <AddRelationshipModal
          form={form}
          setForm={setForm}
          submit={submit}
          saving={saving}
          togglePermission={togglePermission}
          inp={inp}
          onClose={() => setShowModal(false)}
        />
      )}
    </div>
  );
}


interface AddRelationshipForm { childTenantId: string; relationship: string; permissions: string[] }
interface AddRelationshipModalProps {
  form: AddRelationshipForm;
  setForm: React.Dispatch<React.SetStateAction<AddRelationshipForm>>;
  submit: (e: React.FormEvent) => void;
  saving: boolean;
  togglePermission: (perm: string) => void;
  inp: string;
  onClose: () => void;
}

// Add Relationship dialog. Extracted so useFocusRestore captures the trigger
// on mount and restores it on close (#4201). dialog semantics + keyboard (#4103).
function AddRelationshipModal({
  form, setForm, submit, saving, togglePermission, inp, onClose,
}: AddRelationshipModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId('add-relationship-dialog');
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
              <h3 id={titleId} className="font-semibold text-lg">Add Child Relationship</h3>
              <button onClick={close} aria-label="Close dialog"><X className="w-4 h-4 text-muted-foreground" /></button>
            </div>
            <form onSubmit={submit} className="space-y-4">
              <div>
                <label htmlFor="hier-child-tenant-id" className="block text-xs font-medium text-muted-foreground mb-1">Child Tenant ID *</label>
                <input id="hier-child-tenant-id" value={form.childTenantId} onChange={e => setForm(f => ({ ...f, childTenantId: e.target.value }))} required className={inp} placeholder="e.g. tenant_abc123" />
              </div>
              <div>
                <label htmlFor="hier-relationship-type" className="block text-xs font-medium text-muted-foreground mb-1">Relationship Type</label>
                <select id="hier-relationship-type" value={form.relationship} onChange={e => setForm(f => ({ ...f, relationship: e.target.value }))} className={inp}>
                  {RELATIONSHIP_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <span id="hier-permissions-label" className="block text-xs font-medium text-muted-foreground mb-3">Permissions</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="group" aria-labelledby="hier-permissions-label">
                  {AVAILABLE_PERMISSIONS.map(perm => (
                    <label key={perm} className={cn('flex items-center gap-2 p-2 rounded-lg border cursor-pointer transition-colors text-sm',
                      form.permissions.includes(perm) ? 'border-violet-300 bg-violet-50 dark:border-violet-700 dark:bg-violet-950/20' : 'border-border hover:bg-accent')}>
                      <input type="checkbox" checked={form.permissions.includes(perm)} onChange={() => togglePermission(perm)} className="rounded border-border" />
                      <span className="text-xs">{perm.replace('_', ' ')}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex gap-2 justify-end pt-2">
                <button type="button" onClick={close} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
                <button type="submit" disabled={saving || !form.childTenantId}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Create
                </button>
              </div>
            </form>
          </div>
        </div>
  );
}
