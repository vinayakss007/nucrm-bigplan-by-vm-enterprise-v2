/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useRef, useCallback, useId } from 'react';
import { useFocusTrap, useFocusRestore, useEscapeKey } from '@/lib/a11y';
import { useDebounce } from '@/lib/react/optimizations';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Users, Search, Crown, Plus, ArrowRight, AlertTriangle, Loader2, Edit, UserX, X, Save } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { createUserSchema, validateForm } from '@/lib/validation/forms';

interface UserData {
  id: string;
  email: string;
  full_name?: string;
  is_super_admin: boolean;
  created_at: string;
  metadata?: { role?: string; account_status?: string };
  memberships?: Array<{ tenant_name: string; plan: string }>;
}

interface MeData {
  userId: string;
  ownTenantId?: string;
}

/**
 * Super Admin Users Page
 * 
 * Super admin status can ONLY be set:
 * 1. During initial setup via POST /api/setup/create-admin
 * 2. Via Transfer (current admin gives it to another user)
 * 
 * There is NO Promote/Demote/Revoke buttons.
 * Transfer is the ONLY way to change super admin ownership.
 */

function EditUserDialog({ user, onSave, onClose }: { user: UserData; onSave: () => void; onClose: () => void }) {
  const [form, setForm] = useState({
    full_name: user.full_name || '',
    role: user.metadata?.role || 'user',
    status: user.metadata?.account_status || 'active',
  });
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-muted/30 text-sm text-foreground placeholder-muted-foreground focus:outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500";
  const lbl = "block text-xs font-medium text-muted-foreground mb-1";

  // #1328: PATCH via useMutation (was raw fetch + useState saving flag).
  const saveMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/superadmin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: user.id, ...form }),
      });
    },
    onSuccess: () => { toast.success('User updated'); onSave(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const saving = saveMutation.isPending;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    saveMutation.mutate();
  };

    const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const restoreFocus = useFocusRestore(dialogRef);
  const close = useCallback(() => { onClose(); restoreFocus(); }, [onClose, restoreFocus]);
  useEscapeKey(close);
  useFocusTrap(dialogRef);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-md rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-border">
          <p id={titleId} className="text-sm font-bold text-foreground">Edit User</p>
          <button onClick={close} aria-label="Close edit user dialog" className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
        </div>
        <form onSubmit={save} className="p-6 space-y-4">
          <div>
            <label htmlFor="sau-email" className={lbl}>Email</label>
            <p className="text-sm text-muted-foreground">{user.email}</p>
          </div>
          <div>
            <label htmlFor="sau-full-name" className={lbl}>Full Name</label>
            <input id="sau-email" id="sau-full-name" value={form.full_name} onChange={e => setForm(f => ({ ...f, full_name: e.target.value }))} className={inp} placeholder="Full name" />
          </div>
          <div>
            <label htmlFor="sau-role" className={lbl}>Role</label>
            <select id="sau-role" value={form.role} onChange={e => setForm(f => ({ ...f, role: e.target.value }))} className={inp}>
              <option value="admin">Admin</option>
              <option value="user">User</option>
              <option value="viewer">Viewer</option>
            </select>
          </div>
          <div>
            <label htmlFor="sau-status" className={lbl}>Status</label>
            <select id="sau-status" value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value }))} className={inp}>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
            </select>
          </div>
          <div className="flex gap-2 justify-end pt-2 border-t border-border">
            <button type="button" onClick={close} className="px-4 py-2 rounded-xl border border-border text-xs text-muted-foreground hover:text-foreground transition-colors">Cancel</button>
            <button type="submit" disabled={saving} className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold disabled:opacity-50 transition-colors">
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <Save className="w-3.5 h-3.5" />Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function SuperAdminUsersPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 250);
  const [showCreate, setShowCreate] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [transferTarget, setTransferTarget] = useState('');
  const [editUser, setEditUser] = useState<UserData | null>(null);
  const [form, setForm]     = useState({ email:'', full_name:'', password:'' });
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-muted/30 text-sm text-foreground placeholder-muted-foreground focus:outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500";
  const lbl = "block text-xs font-medium text-muted-foreground mb-1";

  // #1328: reads via TanStack Query (were parallel raw fetch + useEffect).
  // The users URL depends on search, so it's part of the query key.
  const usersUrl = '/api/superadmin/users' + (debouncedSearch ? `?q=${encodeURIComponent(debouncedSearch)}` : '');
  const usersQuery = useApiQuery<{ data?: UserData[] }>(['superadmin', 'users', debouncedSearch], usersUrl);
  const meQuery = useApiQuery<{ data?: MeData } & Partial<MeData>>(['superadmin', 'me'], '/api/superadmin/me');
  // #1093 — read the standardized `data` envelope (falls back to the flat body).
  const users: UserData[] = usersQuery.data?.data ?? [];
  const me: MeData | null = (meQuery.data?.data ?? (meQuery.data as MeData | undefined)) ?? null;
  const loading = usersQuery.isLoading;

  // #2872: this page invalidates its own key after create, deactivate and the edit dialog, and
  // TanStack keeps `data` when a refetch of a query that already succeeded fails. The three flags
  // below it were the only states it could name — loading is over, `error` says failed, `filtered`
  // has rows — so a refused refresh matched none of them and rendered the last read with no
  // affordance at all. The operator looking for the account they just created got no row, no
  // banner and no reason, and the obvious second click is a duplicate user.
  const failed = Boolean(usersQuery.error) && !usersQuery.data;
  const stale = Boolean(usersQuery.error) && Boolean(usersQuery.data);
  const reason = usersQuery.error?.message || 'no response from the server';
  // The identity read gates three claims here, none of them a row action: which account carries the
  // `YOU` marker, how many *other* super admins there are, and whom admin status may be handed to.
  // `me === null` answered each of them as "you are not among them", which is a claim the failed
  // read never established. (Your own row could never be deactivated anyway: you are a super admin
  // and `!u.is_super_admin` already excludes those from that button.)
  const meFailed = Boolean(meQuery.error) && !me;
  const meReason = meQuery.error?.message || 'no response from the server';

  const invalidateUsers = () => queryClient.invalidateQueries({ queryKey: ['superadmin', 'users'] });

  const transferMutation = useMutation({
    mutationFn: async () => {
      const d = await fetchJsonOrThrow<{ message?: string }>('/api/superadmin/transfer-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetUserId: transferTarget }),
      });
      return d;
    },
    onSuccess: (d) => {
      toast.success(d.message || 'Transferred');
      setShowTransfer(false);
      setTransferTarget('');
      // #1267: intentional full reload — ownership transfer invalidates the
      // current session, so force a clean navigation to the login page.
      setTimeout(() => { window.location.href = '/auth/login'; }, 2000);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const transferSuperAdmin = () => {
    if (!transferTarget) { toast.error('Select a target user'); return; }
    transferMutation.mutate();
  };

  const createMutation = useMutation({
    mutationFn: async () => {
      await fetchJsonOrThrow('/api/superadmin/users',{ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ ...form, is_super_admin: false }) });
    },
    onSuccess: () => { toast.success('User created'); setShowCreate(false); setForm({email:'',full_name:'',password:''}); invalidateUsers(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const createUser = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateForm(createUserSchema, form);
    if (!validation.success) {
      toast.error(validation.errors._form || Object.values(validation.errors)[0] || 'Please check the form and try again.');
      return;
    }
    createMutation.mutate();
  };

  const patchMutation = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      await fetchJsonOrThrow('/api/superadmin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => invalidateUsers(),
  });
  const deactivateUser = (userId: string) => {
    patchMutation.mutate({ id: userId, status: 'suspended' }, {
      onSuccess: () => toast.success('User deactivated'),
      onError: (e: Error) => toast.error(e.message),
    });
  };

  const filtered = users.filter(u => !search || u.email?.includes(search) || u.full_name?.toLowerCase()?.includes(search.toLowerCase()));
  const transferTargets = me ? users.filter(u => u.id !== me.userId) : [];
  const otherAdmins = transferTargets.filter(u => u.is_super_admin);

  return (
    <div className="space-y-5 max-w-6xl">
      {editUser && <EditUserDialog user={editUser} onSave={() => { setEditUser(null); invalidateUsers(); }} onClose={() => setEditUser(null)} />}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-foreground flex items-center gap-2"><Users className="w-5 h-5 text-violet-400"/>All Users</h1>
          <p className="text-xs text-muted-foreground">{failed ? '—' : users.length} users across all organizations · {failed ? '—' : users.filter(u=>u.is_super_admin).length} super admin(s)</p>
        </div>
        <div className="flex gap-2">
          <button onClick={()=>setShowTransfer(s=>!s)} className="flex items-center gap-2 px-4 py-2 rounded-xl border border-amber-300/30 dark:border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/20 text-sm font-semibold transition-colors">
            <ArrowRight className="w-4 h-4"/>Transfer Admin
          </button>
          <button onClick={()=>setShowCreate(s=>!s)} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold transition-colors">
            <Plus className="w-4 h-4"/>Create User
          </button>
        </div>
      </div>

      {/* Transfer Admin Panel */}
      {showTransfer && (
        <div className="rounded-xl border border-amber-300/30 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-950/10 p-5 space-y-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-500"/>
            <p className="text-sm font-semibold text-amber-700 dark:text-amber-400">Transfer Super Admin Status</p>
          </div>
          <p className="text-xs text-muted-foreground">
            This gives the selected user super admin access. You will become a regular user after the transfer.
          </p>
          {meFailed&&<p className="text-xs font-semibold text-amber-700 dark:text-amber-400">The list below is empty because the identity read failed — the page will not guess which account you are not, so there is no transfer target until it recovers.</p>}
          <div className="flex gap-3 items-end">
            <div className="flex-1">
              <label htmlFor="sau-select-target-user" className={lbl}>Select target user</label>
              <select id="sau-select-target-user" value={transferTarget} onChange={e=>setTransferTarget(e.target.value)} className={inp}>
                <option value="">— Choose a user —</option>
                {transferTargets.map(u => (
                  <option key={u.id} value={u.id} className="bg-card">
                    {u.full_name || u.email} {u.is_super_admin ? '(already admin)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <button onClick={transferSuperAdmin} disabled={transferMutation.isPending || !transferTarget}
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-50">
              {transferMutation.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin"/>}
              Transfer & Step Down
            </button>
          </div>
          {otherAdmins.length > 0 && (
            <p className="text-[10px] text-muted-foreground">
              ℹ️ There are {otherAdmins.length} other super admin(s). Transferring will add another admin without removing yours.
            </p>
          )}
        </div>
      )}

      {/* Search */}
      <div className="relative max-w-sm">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground/30"/>
        <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search by email or name..."
          className="w-full pl-9 pr-4 py-2 rounded-xl border border-border bg-muted/30 text-sm text-foreground placeholder-muted-foreground focus:outline-none focus:border-violet-500"/>
      </div>

      {/* Create form — NO super admin checkbox */}
      {showCreate && (
        <form onSubmit={createUser} className="rounded-xl border border-border bg-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-foreground">Create User</p>
            <p className="text-[10px] px-2 py-1 rounded bg-violet-100 dark:bg-violet-950/30 text-violet-600 dark:text-violet-400 font-bold">Regular user only</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label htmlFor="sau-email-2" className={lbl}>Email *</label><input id="sau-email-2" type="email" value={form.email} onChange={e=>setForm(f=>({...f,email:e.target.value}))} required className={inp}/></div>
            <div><label htmlFor="sau-full-name-2" className={lbl}>Full Name</label><input id="sau-full-name-2" value={form.full_name} onChange={e=>setForm(f=>({...f,full_name:e.target.value}))} className={inp}/></div>
            <div><label htmlFor="sau-password" className={lbl}>Password *</label><input id="sau-password" type="password" value={form.password} onChange={e=>setForm(f=>({...f,password:e.target.value}))} required minLength={12} placeholder="12+ chars, uppercase, number, special" className={inp}/></div>
          </div>
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={()=>setShowCreate(false)} className="px-4 py-2 rounded-xl border border-border text-xs text-muted-foreground hover:text-foreground transition-colors">Cancel</button>
            <button type="submit" disabled={createMutation.isPending} className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold disabled:opacity-50 transition-colors">
              {createMutation.isPending&&<Loader2 className="w-3.5 h-3.5 animate-spin"/>}Create User
            </button>
          </div>
        </form>
      )}

      {/* Table — with Edit and Deactivate actions */}
      <div className="rounded-xl border border-border bg-card overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead><tr className="border-b border-border">
            {['User','Workspaces','Joined','Status','Actions'].map(h=><th key={h} className="px-4 py-3 text-left text-[10px] font-bold text-muted-foreground uppercase tracking-wide">{h}</th>)}
          </tr></thead>
          <tbody>
            {loading&&<tr><td colSpan={5} className="text-center py-8 text-muted-foreground text-sm">Loading...</td></tr>}
            {stale&&(
              <tr><td colSpan={5}>
                <InlineErrorState
                  message={`Could not refresh the user list, so the accounts below are the last read: ${reason}. A user you just created, edited or deactivated is not reflected here — check before creating the same account twice.`}
                  onRetry={() => void usersQuery.refetch()}
                />
              </td></tr>
            )}
            {failed&&(
              <tr><td colSpan={5}>
                {/* #2829: this table lists every super-admin account. "No users
                    found" after a read that never reached the users table tells
                    the one person who can fix it that there is nothing to fix. */}
                <InlineErrorState
                  message="Could not load the user list — this is a failed request, not an empty table."
                  onRetry={() => void usersQuery.refetch()}
                />
              </td></tr>
            )}
            {meFailed&&(
              <tr><td colSpan={5}>
                <InlineErrorState
                  message={`Could not read which account is yours: ${meReason}. No row carries the "you" marker, and admin transfer is unavailable until it recovers.`}
                  onRetry={() => void meQuery.refetch()}
                />
              </td></tr>
            )}
            {!loading&&!usersQuery.error&&!filtered.length&&<tr><td colSpan={5} className="text-center py-12 text-muted-foreground text-sm">No users found</td></tr>}
            {filtered.map(u=>(
              <tr key={u.id} className="border-b border-border last:border-0 hover:bg-muted/20 transition-colors">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-gradient-to-br from-violet-500 to-indigo-500 flex items-center justify-center text-white text-xs font-bold shrink-0">
                      {(u.full_name||u.email)?.charAt(0)?.toUpperCase()}
                    </div>
                    <div>
                      <Link href={`/superadmin/users/${u.id}`} className="text-sm font-medium text-foreground flex items-center gap-1.5 hover:underline">
                        {u.full_name||'—'}
                        {u.is_super_admin&&<Crown className="w-3 h-3 text-amber-500"/>}
                        {u.id===me?.userId&&<span className="text-[9px] px-1.5 py-0.5 rounded bg-violet-100 dark:bg-violet-950/30 text-violet-600 dark:text-violet-400 font-bold">YOU</span>}
                      </Link>
                      <p className="text-xs text-muted-foreground">{u.email}</p>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3">
                  {(u.memberships??[]).slice(0,3).map((m,i)=>(
                    <div key={i} className="text-xs text-muted-foreground">{m.tenant_name} <span className="text-muted-foreground/50">({m.plan})</span></div>
                  ))}
                  {((u.memberships??[]).length)>3&&<p className="text-[10px] text-muted-foreground/40">+{(u.memberships??[]).length-3} more</p>}
                  {!(u.memberships??[]).length&&<p className="text-xs text-muted-foreground/30">No workspaces</p>}
                </td>
                <td className="px-4 py-3 text-xs text-muted-foreground">{formatDate(u.created_at)}</td>
                <td className="px-4 py-3">
                  <span className={cn('text-[10px] font-bold px-2 py-0.5 rounded-full',
                    u.metadata?.account_status === 'suspended'
                      ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                      : u.is_super_admin
                        ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                        : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  )}>
                    {u.metadata?.account_status === 'suspended' ? 'Suspended' : u.is_super_admin ? 'Super Admin' : 'Active'}
                  </span>
                  {u.metadata?.role && u.metadata.role !== 'user' && (
                    <span className="ml-1.5 text-[10px] text-muted-foreground/60 capitalize">{u.metadata.role}</span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => setEditUser(u)}
                      className="flex items-center gap-1 px-2 py-1 rounded-lg border border-border text-[10px] text-muted-foreground hover:text-foreground hover:bg-muted/30 transition-colors"
                      title="Edit user"
                    >
                      <Edit className="w-3 h-3" />Edit
                    </button>
                    {u.id !== me?.userId && u.metadata?.account_status !== 'suspended' && !u.is_super_admin && (
                      <button
                        onClick={() => deactivateUser(u.id)}
                        className="flex items-center gap-1 px-2 py-1 rounded-lg border border-red-200 dark:border-red-500/20 text-[10px] text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/20 transition-colors"
                        title="Deactivate user"
                      >
                        <UserX className="w-3 h-3" />Deactivate
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
