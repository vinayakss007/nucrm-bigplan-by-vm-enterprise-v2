/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useRef, useCallback, useId } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Shield, Plus, Edit, Trash2, Save, Lock, ChevronDown, Check, Crown, ShieldX } from 'lucide-react';
import { PERMISSIONS, PERMISSION_CATEGORIES } from '@/lib/permissions/definitions';
import { confirmThen } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import { cn } from '@/lib/utils';
import { useFocusTrap, useFocusRestore, useEscapeKey } from '@/lib/a11y';
import toast from 'react-hot-toast';

const DANGER_COLORS = { safe:'text-emerald-500', moderate:'text-amber-500', danger:'text-red-500' };

interface Role {
  id?: string;
  name?: string;
  description?: string;
  slug?: string;
  permissions?: Record<string, boolean>;
}

function RoleEditor({ role, onSave, onClose }: {
  role: Role | null;
  onSave: (data: Role) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(role?.name||'');
  const [description, setDescription] = useState(role?.description||'');
  const [permissions, setPermissions] = useState<Record<string,boolean>>(role?.permissions||{});
  const [saving, setSaving] = useState(false);
  const [openCat, setOpenCat] = useState<string|null>(PERMISSION_CATEGORIES[0] ?? null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);
  const toggle = (id: string) => setPermissions(p => ({...p, [id]: !p[id]}));
  const setCatAll = (cat: string, val: boolean) => { const ps = PERMISSIONS.filter(p => p.category===cat); setPermissions(prev => { const n={...prev}; ps.forEach(p => { n[p.id]=val; }); return n; }); };
  const granted = Object.values(permissions).filter(Boolean).length;

  const save = async () => {
    if (!name.trim()) { toast.error('Name required'); return; }
    setSaving(true);
    const url = role?.id ? `/api/tenant/roles/${role.id}` : '/api/tenant/roles';
    try {
      const data = await fetchJsonOrThrow<{ data: Role }>(url, { method: role?.id ? 'PATCH' : 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ name, description, permissions }) });
      toast.success(role?.id ? 'Role updated' : 'Role created');
      onSave(data.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/50 backdrop-blur-sm" onClick={close} />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="relative bg-card border border-border rounded-2xl shadow-2xl w-full max-h-[90vh] flex flex-col animate-scale-in">
        <div className="flex items-center justify-between p-5 border-b border-border shrink-0">
          <div><h2 id={titleId} className="font-semibold">{role?.id ? `Edit: ${role.name}` : 'New Role'}</h2><p className="text-xs text-muted-foreground">{granted}/{PERMISSIONS.length} permissions</p></div>
          <button onClick={close} aria-label="Close role editor" className="min-h-11 min-w-11 rounded-lg hover:bg-accent flex items-center justify-center text-muted-foreground">✕</button>
        </div>
        <div className="flex-1 overflow-y-auto scrollbar-thin p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label htmlFor="role-name" className="block text-xs font-medium text-muted-foreground mb-1">Role Name</label><input id="role-name" value={name} onChange={e => setName(e.target.value)} disabled={role?.slug==='admin'} className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 disabled:opacity-60" /></div>
            <div><label htmlFor="role-description" className="block text-xs font-medium text-muted-foreground mb-1">Description</label><input id="role-description" value={description} onChange={e => setDescription(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" /></div>
          </div>
          {PERMISSION_CATEGORIES.map(cat => {
            const catPs = PERMISSIONS.filter(p => p.category===cat);
            const catGranted = catPs.filter(p => permissions[p.id]).length;
            const open = openCat===cat;
            return (
              <div key={cat} className="border border-border rounded-xl overflow-hidden">
                {/* A button cannot contain buttons: the row is a div, the
                    expand control is one button, and All/None sit beside it. */}
                <div className="w-full flex items-center justify-between px-4 py-3 bg-muted/30 hover:bg-accent transition-colors">
                  <button type="button" onClick={() => setOpenCat(open?null:cat)} aria-expanded={open} className="flex items-center gap-3 flex-1 min-w-0 text-left">
                    <Shield className="w-4 h-4 text-violet-500 shrink-0" />
                    <span className="text-sm font-semibold">{cat}</span>
                    <span className="text-xs text-muted-foreground">{catGranted}/{catPs.length}</span>
                    <ChevronDown className={cn('w-4 h-4 text-muted-foreground transition-transform', open&&'rotate-180')} />
                  </button>
                  {role?.slug!=='admin' && (
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => setCatAll(cat,true)} className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400">All</button>
                      <button type="button" onClick={() => setCatAll(cat,false)} className="text-[11px] px-2 py-0.5 rounded-full bg-red-100 text-red-600 dark:bg-red-900/20 dark:text-red-400">None</button>
                    </div>
                  )}
                </div>
                {open && <div className="divide-y divide-border">
                  {catPs.map(perm => {
                    const g = permissions[perm.id]||false;
                    return (
                      <div key={perm.id} className={cn('flex items-center gap-3 px-4 py-3 transition-colors', g?'bg-emerald-50/50 dark:bg-emerald-950/10':'hover:bg-accent/50')}>
                        <button type="button" onClick={() => role?.slug!=='admin' && toggle(perm.id)} disabled={role?.slug==='admin'}
                          className={cn('w-6 h-6 rounded-lg border-2 flex items-center justify-center transition-all shrink-0', g?'bg-emerald-500 border-emerald-500':'border-border hover:border-violet-400', role?.slug==='admin'&&'opacity-60 cursor-not-allowed')}>
                          {g && <Check className="w-3 h-3 text-white" />}
                        </button>
                        <div className="flex-1"><p className="text-sm font-medium">{perm.label}</p><p className="text-xs text-muted-foreground">{perm.description}</p></div>
                        <span className={cn('text-[11px] font-semibold', DANGER_COLORS[perm.dangerLevel])}>{perm.dangerLevel==='danger'?'⚠ Destructive':perm.dangerLevel==='moderate'?'● Write':'● Read'}</span>
                      </div>
                    );
                  })}
                </div>}
              </div>
            );
          })}
        </div>
        <div className="flex gap-3 p-5 border-t border-border shrink-0">
          <button onClick={close} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
          <button onClick={save} disabled={saving||role?.slug==='admin'} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50 flex items-center justify-center gap-2">
            <Save className="w-3.5 h-3.5" />{saving?'Saving...':'Save Role'}
          </button>
        </div>
      </div>
    </div>
  );
}

const ROLES_QUERY = ['tenant', 'roles'] as const;

export default function RolesPermissionsPage() {
  const queryClient = useQueryClient();
  const [editRole, setEditRole] = useState<Role | null>(null);
  const [showEditor, setShowEditor] = useState(false);

  // #1328: list via TanStack Query (was raw fetch + useEffect).
  //
  // #2872: `if (error) toast.error(...)` in the render body was the whole failure channel — four
  // seconds, re-fired on every re-render, over a list that said nothing. `load()` invalidates
  // ROLES_QUERY from `deleteRole`'s onSuccess and from the editor's onSave, so the ordinary state
  // after deleting or saving a role is TanStack keeping `data` through the refused revalidation:
  // real rows plus an error flag. The banner is the durable channel, and it has to tell those two
  // states apart — only a read that never answered may hide the rows or say "No roles yet".
  const { data, isLoading: loading, error, refetch } = useApiQuery<{ data?: Role[] }>(
    ROLES_QUERY,
    '/api/tenant/roles',
  );
  const roles: Role[] = data?.data ?? [];
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(
    ['tenant', 'me'],
    '/api/tenant/me',
  );
  const isAdmin = meData?.is_admin ?? false;
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const load = () => queryClient.invalidateQueries({ queryKey: ROLES_QUERY });

  const deleteRole = useMutation({
    mutationFn: async (id: string) => {
      await fetchJsonOrThrow(`/api/tenant/roles/${id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Deleted'); load(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete'),
  });

  const del = async (id: string) => {
    await confirmThen('Delete this role? Users assigned this role will lose their permissions.', async () => {
      deleteRole.mutate(id);
    });
  };

  if (meLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!isAdmin) return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only administrators can manage roles and permissions.</p>
    </div>
  );

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-center justify-between">
        <div><h1 className="text-lg font-bold">Roles & Permissions</h1><p className="text-sm text-muted-foreground">Control what each role can do</p></div>
        <button onClick={() => { setEditRole(null); setShowEditor(true); }} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium transition-colors"><Plus className="w-4 h-4" />New Role</button>
      </div>
      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the roles below are the last read: ${reason}. A role you just created, saved or deleted may not be reflected here.`}
          onRetry={refetch}
        />
      )}
      {loading ? <div className="text-center py-8 text-sm text-muted-foreground">Loading...</div> : failed ? (
        <InlineErrorState message={`Failed to load roles: ${reason}`} onRetry={refetch} />
      ) : !roles.length ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <Shield className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No roles yet</p>
          <p className="text-sm text-muted-foreground mt-1">Create a role to control what each team member can do</p>
        </div>
      ) : (
        <div className="space-y-3">
          {roles.map(role => {
            const g = role.permissions?.all ? PERMISSIONS.length : Object.values(role.permissions||{}).filter(Boolean).length;
            return (
              <div key={role.id} className="admin-card p-5 group hover:border-violet-400/30 transition-all">
                <div className="flex items-start justify-between">
                  <div className="flex items-start gap-3 flex-1">
                    <div className="w-10 h-10 rounded-xl bg-violet-100 dark:bg-violet-900/20 flex items-center justify-center shrink-0">
                      {role.slug==='admin' ? <Crown className="w-5 h-5 text-amber-500" /> : <Shield className="w-5 h-5 text-violet-600" />}
                    </div>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold text-sm">{role.name}</p>
                        {['admin','manager','sales','viewer'].includes(role.slug ?? '') && <span className="text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-500 px-1.5 py-0.5 rounded-full flex items-center gap-1"><Lock className="w-2.5 h-2.5" />System</span>}
                      </div>
                      {role.description && <p className="text-xs text-muted-foreground mt-0.5">{role.description}</p>}
                      <p className="text-xs text-muted-foreground mt-1">{role.permissions?.all ? `All ${PERMISSIONS.length}` : g} permission{g!==1?'s':''}</p>
                    </div>
                  </div>
                  <div className="flex gap-1 ml-3 max-md:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity">
                    <button onClick={() => { setEditRole(role); setShowEditor(true); }} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-border hover:bg-accent transition-colors"><Edit className="w-3 h-3" />{['admin','manager','sales','viewer'].includes(role.slug ?? '')?'View':'Edit'}</button>
                    {!['admin','manager','sales','viewer'].includes(role.slug ?? '') && <button onClick={() => role.id && del(role.id)} aria-label={`Delete role ${role.name}`} className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/20 dark:hover:text-red-400 text-muted-foreground transition-colors"><Trash2 className="w-3.5 h-3.5" /></button>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {showEditor && <RoleEditor role={editRole} onSave={() => { load(); setShowEditor(false); }} onClose={() => setShowEditor(false)} />}
    </div>
  );
}
