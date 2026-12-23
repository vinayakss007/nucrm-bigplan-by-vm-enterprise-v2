/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { Users, Plus, Mail, UserMinus, AlertTriangle, CheckCircle, Clock, Loader2 } from 'lucide-react';
import { cn, formatDate, formatRelativeTime, getInitials } from '@/lib/utils';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import toast from 'react-hot-toast';
import { useFormValidation } from '@/lib/hooks/use-form-validation';

const inviteValidationRules = {
  email: {
    required: true,
    pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  },
};

const directValidationRules = {
  email: {
    required: true,
    pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  },
  full_name: {
    required: true,
    minLength: 2,
  },
  password: {
    required: true,
    minLength: 12,
  },
};

interface TeamMember {
  id: string; user_id: string;
  full_name?: string; email: string;
  role_slug: string; role_name?: string;
  email_verified?: boolean;
  contact_count?: number; deal_count?: number; task_count?: number;
  joined_at?: string;
}
interface TeamInvitation {
  id: string; email: string; role_slug: string; expires_at: string;
}
interface TeamRole {
  id: string; slug: string; name: string;
}

/**
 * #2730 — the shape GET /api/tenant/members really answers with (route.ts:142-175).
 * The props from team/page.tsx:26-54 are snake_case, so the old `TeamMember[]`
 * typing on reload() let camelCase rows into snake_case state, and every reload
 * after an invite, role change or remove rendered those rows blank. Timestamps
 * are ISO strings — JSON has no Date.
 */
interface ApiMemberRow {
  id: string; userId: string; email: string; roleSlug: string;
  fullName: string | null; roleName: string | null; joinedAt: string | null;
  emailVerified: boolean | null;
  contactCount: number; dealCount: number; taskCount: number;
}
interface ApiInvitationRow { id: string; email: string; roleSlug: string; expiresAt: string; }

const toTeamMember = (r: ApiMemberRow): TeamMember => ({
  id: r.id, user_id: r.userId, email: r.email, role_slug: r.roleSlug,
  full_name: r.fullName ?? undefined, role_name: r.roleName ?? undefined,
  email_verified: r.emailVerified ?? undefined,
  contact_count: r.contactCount, deal_count: r.dealCount, task_count: r.taskCount,
  joined_at: r.joinedAt ?? undefined,
});

const toTeamInvitation = (r: ApiInvitationRow): TeamInvitation => ({
  id: r.id, email: r.email, role_slug: r.roleSlug, expires_at: r.expiresAt,
});

const ROLE_COLORS: Record<string,string> = {
  admin:        'bg-amber-100 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400',
  lead_manager: 'bg-violet-100 text-violet-700 dark:bg-violet-900/20 dark:text-violet-400',
  manager:      'bg-blue-100 text-blue-700 dark:bg-blue-900/20 dark:text-blue-400',
  sales_rep:    'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400',
  viewer:       'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
};

const ROLE_DESCRIPTIONS: Record<string,string> = {
  admin:        'Full access. Can delete anything. Can manage all team members.',
  lead_manager: 'Assign & revoke leads/contacts. Cannot delete data.',
  manager:      'View all. Create & edit. Cannot delete. Can invite.',
  sales_rep:    'Create & edit own records only. Cannot view others.',
  viewer:       'Read-only access to all records.',
};

function RemoveMemberModal({ member, members, onConfirm, onClose }: {
  member: TeamMember; members: TeamMember[];
  onConfirm: (reassignTo: string, reason: string) => void;
  onClose: () => void;
}) {
  const [reassignTo, setReassignTo] = useState('');
  const [reason, setReason] = useState('');
  const otherMembers = members.filter((m: TeamMember) => m.user_id !== member.user_id && m.role_slug !== 'viewer');
  const hasData = (member.contact_count||0)+(member.deal_count||0)+(member.task_count||0) > 0;

  return (
    <Dialog open onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <DialogContent className="bg-card border-border rounded-2xl shadow-2xl max-w-md p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-950/30 flex items-center justify-center">
            <UserMinus className="w-5 h-5 text-red-600" aria-hidden="true" />
          </div>
          <div>
            <DialogTitle className="font-bold">Remove {member.full_name||member.email}?</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">Their account stays — only workspace access is removed</DialogDescription>
          </div>
        </div>

        {hasData && (
          <div className="p-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-xl space-y-2">
            <p className="text-xs font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5"/>This member owns data:
            </p>
            <div className="flex gap-3 text-xs text-amber-600">
              {(member.contact_count??0) > 0 && <span>{member.contact_count??0} contacts</span>}
              {(member.deal_count??0) > 0 && <span>{member.deal_count??0} deals</span>}
              {(member.task_count??0) > 0 && <span>{member.task_count??0} open tasks</span>}
            </div>
            <div>
              <label htmlFor="team-reassign-data-to" className="block text-xs font-medium text-amber-700 dark:text-amber-400 mb-1">Reassign data to</label>
              <select id="team-reassign-data-to" value={reassignTo} onChange={e=>setReassignTo(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-amber-500">
                <option value="">Reassign to me (admin)</option>
                {otherMembers.map((m: TeamMember) => <option key={m.user_id} value={m.user_id}>{m.full_name||m.email} ({m.role_slug})</option>)}
              </select>
            </div>
          </div>
        )}

        <div className="p-3 bg-blue-50 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900 rounded-xl">
          <p className="text-xs text-blue-600 dark:text-blue-400 flex items-start gap-1.5">
            <CheckCircle className="w-3.5 h-3.5 shrink-0 mt-0.5"/>
            <span><strong>No data is deleted.</strong> All contacts, deals, notes, and activity history are preserved and reassigned. The user's account remains — they just lose access to this workspace.</span>
          </p>
        </div>

        <div>
          <label htmlFor="team-reason-optional" className="block text-xs font-medium text-muted-foreground mb-1">Reason (optional)</label>
          <input id="team-reason-optional" value={reason} onChange={e=>setReason(e.target.value)} placeholder="e.g. Left company, role change..." className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
        </div>

        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} className="flex-1 py-2 rounded-xl border border-border text-sm hover:bg-accent transition-colors">Cancel</button>
          <button type="button" onClick={() => onConfirm(reassignTo, reason)}
            className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold transition-colors">
            Remove & Reassign Data
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface TeamSettingsClientProps {
  members: TeamMember[];
  invitations: TeamInvitation[];
  roles: TeamRole[];
  _tenantId: string;
  currentUserId: string;
}

export default function TeamSettingsClient({ members: initialMembers, invitations: initialInvitations, roles, _tenantId, currentUserId }: TeamSettingsClientProps) {
  const [members, setMembers]         = useState(initialMembers ?? []);
  const [roleSavingId, setRoleSavingId] = useState<string | null>(null);
  const [invitations, setInvitations] = useState(initialInvitations ?? []);
  const [showInvite, setShowInvite]   = useState(false);
  const [mode, setMode]               = useState<'invite' | 'direct'>('invite');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole]   = useState('sales_rep');
  const [fullName, setFullName]       = useState('');
  const [password, setPassword]       = useState('');
  const [inviting, setInviting]       = useState(false);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [removeModal, setRemoveModal] = useState<TeamMember | null>(null);
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";
  const { errors: inviteErrors, touched: inviteTouched, validate: inviteValidate, touch: inviteTouch, validateAll: inviteValidateAll, clearErrors: inviteClearErrors } = useFormValidation(inviteValidationRules);
  const { errors: directErrors, touched: directTouched, validate: directValidate, touch: directTouch, validateAll: directValidateAll, clearErrors: directClearErrors } = useFormValidation(directValidationRules);

  // #2231: a failed GET /members must NOT wipe the roster into a false
  // "0 active members" empty state — keep the previous rows and surface an
  // explicit error with retry instead.
  const reload = async () => {
    const result = await fetchJsonSafe<{ data?: ApiMemberRow[]; invitations?: ApiInvitationRow[] }>('/api/tenant/members');
    if (result.status === 'error') {
      setRosterError(result.message);
      toast.error('Failed to refresh the team roster — showing previous data');
      return;
    }
    if (result.status === 'ok') {
      setMembers((result.data.data || []).map(toTeamMember)); setInvitations((result.data.invitations || []).map(toTeamInvitation));
      setRosterError(null);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault(); 
    setInviting(true);
    
    try {
      if (mode === 'invite') {
        if (!inviteValidateAll({ email: inviteEmail })) {
          setInviting(false);
          return;
        }
        const invited = await fetchJsonOrThrow<{ email_failed?: boolean }>('/api/tenant/invite/send',{
          method:'POST', 
          headers:{'Content-Type':'application/json'}, 
          body:JSON.stringify({email:inviteEmail,roleSlug:inviteRole}) 
        });
        // The invite row is created even when the mail is refused; do not
        // report a delivery that did not happen.
        if (invited?.email_failed) toast.error(`Invitation created for ${inviteEmail}, but the email could not be sent`);
        else toast.success(`Invitation sent to ${inviteEmail}`);
        setShowInvite(false);
        setInviteEmail('');
        inviteClearErrors();
        reload();
      } else {
        if (!directValidateAll({ email: inviteEmail, full_name: fullName, password })) {
          setInviting(false);
          return;
        }
        await fetchJsonOrThrow('/api/tenant/members',{
          method:'POST', 
          headers:{'Content-Type':'application/json'}, 
          body:JSON.stringify({
            email: inviteEmail,
            password: password,
            full_name: fullName,
            role_slug: inviteRole
          }) 
        });
        toast.success(`Member ${fullName} created successfully`);
        setShowInvite(false);
        setInviteEmail('');
        setFullName('');
        setPassword('');
        directClearErrors();
        reload();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add member');
    } finally {
      setInviting(false);
    }
  };

  // #2231: mutations must distinguish transport failure (network drop — used
  // to be a silent unhandled rejection) from a non-2xx response (server error).
  const changeRole = async (memberId: string, roleSlug: string) => {
    if (roleSavingId) return;
    const previous = members.find(m => m.id === memberId)?.role_slug;
    setRoleSavingId(memberId);
    // Optimistic so the select cannot sit on a value the server refused;
    // rollback below puts the old role back on failure.
    setMembers(ms => ms.map(m => m.id === memberId ? { ...m, role_slug: roleSlug } : m));
    try {
      await fetchJsonOrThrow('/api/tenant/members',{ method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({memberId,action:'change_role',role_slug:roleSlug}) });
      toast.success('Role updated'); reload();
    } catch (err) {
      if (previous) setMembers(ms => ms.map(m => m.id === memberId ? { ...m, role_slug: previous } : m));
      toast.error(err instanceof Error ? err.message : 'Network error — role was not updated');
    } finally {
      setRoleSavingId(null);
    }
  };

  const removeMember = async (reassignTo: string, reason: string) => {
    const m = removeModal;
    if (!m) return;
    try {
      await fetchJsonOrThrow('/api/tenant/members',{ method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({memberId:m.id,action:'remove',reassignTo,reason}) });
      toast.success(`${m.full_name||m.email} removed. Data reassigned.`); setRemoveModal(null); reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Network error — member was not removed');
    }
  };

  const cancelInvite = async (inviteId: string) => {
    await confirmThen('Cancel this invitation?', async () => {
      try {
        // #2231: the canonical client throws on a refused DELETE, so success is
        // only toasted when the invitation was actually cancelled.
        await fetchJsonOrThrow(`/api/tenant/invite/${inviteId}`,{ method:'DELETE' });
        toast.success('Invitation cancelled'); reload();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Network error — invitation was not cancelled');
      }
    });
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {removeModal && <RemoveMemberModal member={removeModal} members={members} onConfirm={removeMember} onClose={()=>setRemoveModal(null)}/>}

      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-lg font-bold flex items-center gap-2"><Users className="w-5 h-5"/>Team</h1>
          <p className="text-sm text-muted-foreground">{members.length} active member{members.length!==1?'s':''}</p>
          {rosterError && <InlineErrorState className="mt-2 max-w-sm" message={`Failed to refresh roster: ${rosterError}`} onRetry={() => void reload()} />}
        </div>
        <button onClick={()=>setShowInvite(s=>!s)} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold transition-colors">
          <Plus className="w-4 h-4"/>{showInvite ? 'Hide Form' : 'Add Team Member'}
        </button>
      </div>

      {/* Roles info */}
      <div className="admin-card p-4">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Role Capabilities</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {Object.entries(ROLE_DESCRIPTIONS).map(([slug,desc]) => (
            <div key={slug} className="flex items-start gap-2">
              <span className={cn('text-[11px] font-bold px-1.5 py-0.5 rounded-full shrink-0 mt-0.5 capitalize', ROLE_COLORS[slug]||ROLE_COLORS["viewer"])}>
                {slug.replace('_',' ')}
              </span>
              <p className="text-xs text-muted-foreground leading-relaxed">{desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Add Member form */}
      {showInvite && (
        <form onSubmit={handleAddMember} className="admin-card p-5 space-y-4 border-2 border-violet-500/20 shadow-lg shadow-violet-500/5">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div>
              <p className="text-sm font-semibold">{mode === 'invite' ? 'Invite Team Member' : 'Create Team Member'}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {mode === 'invite' ? 'User will receive an email to join' : 'User account will be created immediately'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 p-1 bg-muted rounded-lg shrink-0">
              <button type="button" onClick={() => setMode('invite')} className={cn('px-3 py-1 text-[11px] font-bold rounded-md transition-all', mode === 'invite' ? 'bg-background shadow-sm text-violet-600' : 'text-muted-foreground')}>INVITE</button>
              <button type="button" onClick={() => setMode('direct')} className={cn('px-3 py-1 text-[11px] font-bold rounded-md transition-all', mode === 'direct' ? 'bg-background shadow-sm text-violet-600' : 'text-muted-foreground')}>DIRECT</button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div className="col-span-2 sm:col-span-1">
              <label htmlFor="team-email-address" className="block text-xs font-medium text-muted-foreground mb-1.5">Email Address *</label>
              <input id="team-email-address" type="email" value={inviteEmail} onChange={e=>setInviteEmail(e.target.value)}
                onBlur={() => mode === 'invite'
                  ? inviteTouch('email') && inviteValidate('email', inviteEmail)
                  : directTouch('email') && directValidate('email', inviteEmail)}
                aria-invalid={mode === 'invite' ? !!inviteErrors.email : !!directErrors.email}
                aria-describedby={mode === 'invite' && inviteErrors.email ? 'team-email-error' : mode === 'direct' && directErrors.email ? 'team-email-error-direct' : undefined}
                required placeholder="colleague@company.com"
                className={`${inp} ${
                  (mode === 'invite' ? inviteErrors.email && inviteTouched.email : directErrors.email && directTouched.email)
                    ? 'border-red-300 focus:ring-red-500' : ''
                }`} autoFocus/>
              {mode === 'invite' && inviteErrors.email && inviteTouched.email && (
                <p id="team-email-error" className="mt-1 text-[11px] text-red-600" role="alert">{inviteErrors.email}</p>
              )}
              {mode === 'direct' && directErrors.email && directTouched.email && (
                <p id="team-email-error-direct" className="mt-1 text-[11px] text-red-600" role="alert">{directErrors.email}</p>
              )}
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label htmlFor="team-role" className="block text-xs font-medium text-muted-foreground mb-1.5">Role</label>
              <select id="team-role" value={inviteRole} onChange={e=>setInviteRole(e.target.value)} className={inp}>
                {roles.filter((r: TeamRole)=>r.slug!=='admin').map((r: TeamRole)=>(
                  <option key={r.id} value={r.slug}>{r.name}</option>
                ))}
              </select>
            </div>

            {mode === 'direct' && (
              <>
                <div className="col-span-2 sm:col-span-1 animate-in slide-in-from-left-1 duration-200">
                  <label htmlFor="team-full-name" className="block text-xs font-medium text-muted-foreground mb-1.5">Full Name *</label>
                  <input id="team-full-name" type="text" value={fullName} onChange={e=>setFullName(e.target.value)}
                    onBlur={() => directTouch('full_name') && directValidate('full_name', fullName)}
                    required placeholder="John Doe"
                    aria-invalid={!!directErrors.full_name}
                    aria-describedby={directErrors.full_name ? 'team-name-error' : undefined}
                    className={`${inp} ${directErrors.full_name && directTouched.full_name ? 'border-red-300 focus:ring-red-500' : ''}`}/>
                  {directErrors.full_name && directTouched.full_name && (
                    <p id="team-name-error" className="mt-1 text-[11px] text-red-600" role="alert">{directErrors.full_name}</p>
                  )}
                </div>
                <div className="col-span-2 sm:col-span-1 animate-in slide-in-from-right-1 duration-200">
                  <label htmlFor="team-password" className="block text-xs font-medium text-muted-foreground mb-1.5">Password *</label>
                  <input id="team-password" type="password" value={password} onChange={e=>setPassword(e.target.value)}
                    onBlur={() => directTouch('password') && directValidate('password', password)}
                    required placeholder="••••••••"
                    aria-invalid={!!directErrors.password}
                    aria-describedby={directErrors.password ? 'team-password-error' : undefined}
                    className={`${inp} ${directErrors.password && directTouched.password ? 'border-red-300 focus:ring-red-500' : ''}`}/>
                  {directErrors.password && directTouched.password && (
                    <p id="team-password-error" className="mt-1 text-[11px] text-red-600" role="alert">{directErrors.password}</p>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="flex items-center justify-between gap-4 pt-2">
            <p className="text-[11px] text-muted-foreground flex-1">
              {ROLE_DESCRIPTIONS[inviteRole] || 'Custom role permissions will apply.'}
            </p>
            <div className="flex gap-2 shrink-0">
              <button type="button" onClick={()=>setShowInvite(false)} className="px-4 py-2 rounded-xl border border-border text-sm hover:bg-accent transition-colors">Cancel</button>
              <button type="submit" disabled={inviting} className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50 transition-all shadow-md active:scale-95">
                {inviting ? <Loader2 className="w-3.5 h-3.5 animate-spin"/> : (mode === 'invite' ? <><Mail className="w-3.5 h-3.5"/>Send Invite</> : <><Plus className="w-3.5 h-3.5"/>Create Account</>)}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Members list */}
      <div className="admin-card overflow-hidden">
        <div className="px-5 py-3 border-b border-border flex items-center gap-2">
          <p className="text-sm font-semibold">Active Members ({members.length})</p>
        </div>
        <div className="divide-y divide-border">
          {members.map((m: TeamMember) => {
            const isMe = m.user_id === currentUserId;
            const isAdmin = m.role_slug === 'admin';
            return (
              <div key={m.id} className="flex items-center gap-4 px-5 py-4">
                <div className="w-9 h-9 rounded-full bg-gradient-to-br from-violet-500 to-indigo-500 flex items-center justify-center text-white text-sm font-bold shrink-0">
                  {getInitials(m.full_name||m.email)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium">{m.full_name||'—'}</p>
                    {isMe && <span className="text-[11px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded-full">You</span>}
                    {m.email_verified === false && <span className="text-[11px] bg-amber-100 text-amber-600 dark:bg-amber-900/20 dark:text-amber-400 px-1.5 py-0.5 rounded-full">Unverified</span>}
                  </div>
                  <p className="text-xs text-muted-foreground">{m.email}</p>
                  <div className="flex items-center gap-2 mt-0.5 text-[11px] text-muted-foreground">
                    {(m.contact_count??0) > 0 && <span>{m.contact_count??0} contacts</span>}
                    {(m.deal_count??0) > 0 && <span>{m.deal_count??0} deals</span>}
                    {(m.task_count??0) > 0 && <span>{m.task_count??0} tasks</span>}
                    {m.joined_at && <span>Joined {formatRelativeTime(m.joined_at)}</span>}
                  </div>
                </div>
                {/* Role selector */}
                {!isMe && (
                  <select value={m.role_slug} onChange={e=>changeRole(m.id, e.target.value)} disabled={roleSavingId === m.id}
                    className={cn('text-xs px-2 py-1.5 rounded-lg border border-border bg-transparent focus:outline-none focus:ring-1 focus:ring-violet-500', ROLE_COLORS[m.role_slug]||ROLE_COLORS["viewer"])}>
                    {roles.map((r: TeamRole) =>(
                      <option key={r.id} value={r.slug} className="bg-card text-foreground">{r.name}</option>
                    ))}
                  </select>
                )}
                {isMe && (
                  <span className={cn('text-xs px-2 py-1 rounded-lg font-semibold capitalize', ROLE_COLORS[m.role_slug]||ROLE_COLORS["viewer"])}>
                    {m.role_name||m.role_slug}
                  </span>
                )}
                {/* Remove button */}
                {!isMe && !isAdmin && (
                  <button onClick={()=>setRemoveModal(m)}
                    className="p-1.5 rounded-lg hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/20 text-muted-foreground transition-colors shrink-0" title="Remove member">
                    <UserMinus className="w-4 h-4"/>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Pending invitations */}
      {invitations.length>0 && (
        <div className="admin-card overflow-hidden">
          <div className="px-5 py-3 border-b border-border">
            <p className="text-sm font-semibold">Pending Invitations ({invitations.length})</p>
          </div>
          <div className="divide-y divide-border">
            {invitations.map((inv: TeamInvitation) => (
              <div key={inv.id} className="flex items-center gap-4 px-5 py-3.5">
                <Clock className="w-4 h-4 text-muted-foreground shrink-0"/>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium">{inv.email}</p>
                  <p className="text-xs text-muted-foreground capitalize">
                    {inv.role_slug?.replace('_',' ')} · expires {formatDate(inv.expires_at)}
                  </p>
                </div>
                <button onClick={()=>cancelInvite(inv.id)}
                  className="text-xs text-muted-foreground hover:text-red-500 px-3 py-1.5 rounded-lg border border-border hover:border-red-300 transition-colors shrink-0">
                  Cancel
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
