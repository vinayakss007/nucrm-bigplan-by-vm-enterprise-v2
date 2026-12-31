/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useEffect, useState, useMemo } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { Plane, Save, Loader2, Calendar, User, MessageSquare, AlertCircle, CheckCircle2, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import toast from 'react-hot-toast';
import InlineErrorState from '@/components/shared/inline-error-state';

type MemberApiRow = { userId: string; fullName?: string | null; email?: string };

type OOO = {
  enabled: boolean;
  start_date: string | null;
  end_date: string | null;
  delegate_user_id: string | null;
  auto_reply: string;
  auto_reassign: boolean;
};

const DEFAULT: OOO = {
  enabled: false,
  start_date: null,
  end_date: null,
  delegate_user_id: null,
  auto_reply: '',
  auto_reassign: false,
};

export default function OutOfOfficePage() {
  const [ooo, setOoo] = useState<OOO>(DEFAULT);
  const [original, setOriginal] = useState<OOO | null>(null);

  // #1328: reads via TanStack Query (were parallel raw fetch + useEffect).
  // #2872: `error` + `refetch` are now bound on all three. `useApiQuery` keeps `data`
  // through a refused revalidation, so `error` alone cannot tell an outage (nothing was
  // ever read — the form would seed DEFAULT and a save would write it over the stored
  // config, the roster would read as "no teammates") from a stale read (the rows on
  // screen are the last good answer). Three channels per read, never folded together.
  const { data: oooData, isLoading: oooLoading, error: oooError, refetch: refetchOoo } = useApiQuery<{ out_of_office?: OOO }>(
    ['tenant', 'out-of-office'],
    '/api/user/out-of-office',
  );
  const { data: membersData, isLoading: membersLoading, error: membersError, refetch: refetchMembers } = useApiQuery<{ data?: MemberApiRow[] }>(
    ['tenant', 'members', 'for-ooo'],
    // Assignee view: any member can pick a delegate (the full roster needs team.view).
    '/api/tenant/members?view=assignees',
  );
  const { data: meData, isLoading: meLoading, error: meError, refetch: refetchMe } = useApiQuery<{ user?: { id?: string | null } }>(
    ['tenant', 'me'],
    '/api/tenant/me',
  );
  const loading = oooLoading || membersLoading || meLoading;
  const oooFailed = Boolean(oooError) && !oooData;
  const oooStale = Boolean(oooError) && Boolean(oooData);
  const oooReason = oooError?.message || 'no response from the server';
  const membersFailed = Boolean(membersError) && !membersData;
  const membersStale = Boolean(membersError) && Boolean(membersData);
  const membersReason = membersError?.message || 'no response from the server';
  const meFailed = Boolean(meError) && !meData;
  const meStale = Boolean(meError) && Boolean(meData);
  const meReason = meError?.message || 'no response from the server';
  const meId = meData?.user?.id ?? null;
  const members = useMemo(
    () => (membersData?.data ?? []).map((m) => ({ user_id: m.userId, full_name: m.fullName ?? m.email ?? 'Teammate', email: m.email })),
    [membersData],
  );

  // Seed the editable copy once the OOO config loads (preserves dirty-tracking).
  const fetchedOoo = oooData?.out_of_office ?? null;
  useEffect(() => {
    if (oooData && original === null) {
      const val = fetchedOoo ?? DEFAULT;
      setOoo(val);
      setOriginal(val);
    }
  }, [oooData, fetchedOoo, original]);

  const dirty = original !== null && JSON.stringify(ooo) !== JSON.stringify(original);
  const today = new Date().toISOString().slice(0, 10);
  const inWindow =
    ooo.enabled && ooo.start_date && ooo.end_date &&
    today >= ooo.start_date && today <= ooo.end_date;

  const saveMutation = useMutation({
    mutationFn: async () => {
      // #3408: canonical client throws on a refused save with the server's message.
      return fetchJsonOrThrow<{ reassigned?: Record<string, unknown> }>('/api/user/out-of-office', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ out_of_office: ooo }),
      });
    },
    onSuccess: (d) => {
      const total = ooo.auto_reassign && d.reassigned
        ? Object.values(d.reassigned as Record<string, unknown>).reduce((a: number, b) => a + Number(b ?? 0), 0)
        : 0;
      toast.success(total > 0 ? `Saved. Reassigned ${total} record(s).` : 'Out-of-office saved');
      setOriginal(ooo);
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to save'),
  });
  const saving = saveMutation.isPending;
  const save = () => saveMutation.mutate();

  if (loading) return <div className="flex items-center justify-center h-48 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin" /></div>;

  // #2872: the config read owns this whole editor — every field is seeded from it. When
  // it never answered we must NOT render the form at DEFAULT (the "Available / No
  // upcoming out-of-office" all-clear below is exactly what a failed read would fake),
  // because Save would write the defaults over the stored config. This is the terminal
  // Loading screen gaining a failed arm; a stale read (below) keeps the editor alive.
  if (oooFailed) return (
    <div className="space-y-4 animate-fade-in">
      <h1 className="text-xl font-bold flex items-center gap-2"><Plane className="w-5 h-5 text-violet-600" />Out of Office</h1>
      <InlineErrorState
        message={`Could not load your out-of-office settings (${oooReason}) — this is a failed request, not a "you are available" answer. The editor is withheld so a save cannot write the defaults over your stored config.`}
        onRetry={() => void refetchOoo()}
      />
    </div>
  );

  return (
    <div className="space-y-5 animate-fade-in">
      <div>
        <h1 className="text-xl font-bold flex items-center gap-2"><Plane className="w-5 h-5 text-violet-600" />Out of Office</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Tell NuCRM you're away. Optionally reassign your work to a teammate while you're out.
        </p>
      </div>

      {/* #2872: a refused refresh of the config keeps the form on screen — the rows the
          operator can still act on are the last good read, so say so above them. */}
      {oooStale && (
        <InlineErrorState
          message={`Could not refresh your out-of-office settings, so the window, delegate and reply below are the last read: ${oooReason}. If you changed this from another device since, this form still holds the older version — saving writes what you see here.`}
          onRetry={() => void refetchOoo()}
        />
      )}

      {/* Status banner */}
      <div className={cn(
        'rounded-xl border p-4 flex items-start gap-3',
        inWindow
          ? 'border-amber-300 bg-amber-50 dark:bg-amber-950/20'
          : 'border-border bg-card'
      )}>
        {inWindow ? <Plane className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" /> : <CheckCircle2 className="w-5 h-5 text-emerald-600 mt-0.5 shrink-0" />}
        <div className="text-sm">
          {inWindow ? (
            <>
              <p className="font-semibold text-amber-700 dark:text-amber-300">You're currently away</p>
              <p className="text-amber-700/70 dark:text-amber-300/70">
                Active until {ooo.end_date}.
                {ooo.delegate_user_id && (
                  <> Work routes to{' '}
                    <strong>{members.find(m => m.user_id === ooo.delegate_user_id)?.full_name ?? 'your delegate'}</strong>.
                  </>
                )}
              </p>
            </>
          ) : (
            <>
              <p className="font-semibold">Available</p>
              <p className="text-muted-foreground">No upcoming out-of-office.</p>
            </>
          )}
        </div>
      </div>

      {/* Toggle */}
      <Section icon={Plane} title="Enable">
        <ToggleRow
          label="Set me as out of office"
          desc="When the date window is active, your delegate receives new assignments and can be auto-handed your existing work."
          checked={ooo.enabled}
          onChange={v => setOoo(o => ({ ...o, enabled: v }))}
        />
      </Section>

      {/* Dates */}
      <Section icon={Calendar} title="Date window">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label htmlFor="ooo-starts" className="block text-xs font-medium text-muted-foreground mb-1">Starts</label>
            <input id="ooo-starts"
              type="date"
              value={ooo.start_date ?? ''}
              onChange={e => setOoo(o => ({ ...o, start_date: e.target.value || null }))}
              disabled={!ooo.enabled}
              className={cn(inp, !ooo.enabled && 'opacity-50')}
              min={today}
            />
          </div>
          <div>
            <label htmlFor="ooo-ends" className="block text-xs font-medium text-muted-foreground mb-1">Ends</label>
            <input id="ooo-ends"
              type="date"
              value={ooo.end_date ?? ''}
              onChange={e => setOoo(o => ({ ...o, end_date: e.target.value || null }))}
              disabled={!ooo.enabled}
              className={cn(inp, !ooo.enabled && 'opacity-50')}
              min={ooo.start_date ?? today}
            />
          </div>
        </div>
      </Section>

      {/* Delegate */}
      <Section icon={User} title="Delegate">
        {/* #2872: the roster and identity reads own the picker below. Reachability kept:
            neither failure disables the toggle or Save — only the delegate choice degrades,
            and the picker says why rather than silently looking empty. */}
        {membersFailed && (
          <InlineErrorState
            message={`Could not load your teammates (${membersReason}) — this is a failed request, not a workspace with no one to hand work to. Pick a delegate after a retry succeeds.`}
            onRetry={() => void refetchMembers()}
          />
        )}
        {membersStale && (
          <InlineErrorState
            message={`Could not refresh the teammate list, so the delegate options below are the last read: ${membersReason}. A teammate added or removed recently may not be reflected here.`}
            onRetry={() => void refetchMembers()}
          />
        )}
        {(meFailed || meStale) && (
          <InlineErrorState
            message={meFailed
              ? `Could not confirm which teammate you are (${meReason}) — the delegate list below may still include yourself.`
              : `Could not refresh who you are, so the delegate list below may still include yourself from the last read: ${meReason}.`}
            onRetry={() => void refetchMe()}
          />
        )}
        <div>
          <label htmlFor="ooo-hand-work-to" className="block text-xs font-medium text-muted-foreground mb-1">Hand work to</label>
          <select id="ooo-hand-work-to"
            className={inp}
            value={ooo.delegate_user_id ?? ''}
            onChange={e => setOoo(o => ({ ...o, delegate_user_id: e.target.value || null }))}
            disabled={!ooo.enabled}
          >
            <option value="">— Choose a teammate —</option>
            {members
              .filter(m => m.user_id !== meId)
              .map(m => (
                <option key={m.user_id} value={m.user_id}>
                  {m.full_name} {m.email && `(${m.email})`}
                </option>
              ))}
          </select>
          <p className="text-[11px] text-muted-foreground mt-1">
            Assignment rules and round-robin will skip you while you're away.
          </p>
        </div>

        <ToggleRow
          label="Also reassign my open work right now"
          desc="Move every open lead, contact, deal and pending task currently assigned to you to the delegate."
          checked={ooo.auto_reassign}
          onChange={v => setOoo(o => ({ ...o, auto_reassign: v }))}
          disabled={!ooo.enabled || !ooo.delegate_user_id}
          danger
        />
        {ooo.enabled && ooo.auto_reassign && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/20 p-3 flex items-start gap-2 text-xs">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-amber-700 dark:text-amber-300">
              Saving will move every open record assigned to you to your delegate.
              This is logged in the audit trail and can't be auto-reverted.
            </p>
          </div>
        )}
      </Section>

      {/* Auto-reply */}
      <Section icon={MessageSquare} title="Auto-reply (optional)">
        <textarea
          rows={4}
          value={ooo.auto_reply}
          onChange={e => setOoo(o => ({ ...o, auto_reply: e.target.value }))}
          className={inp}
          placeholder="I'm away from May 27 to June 3 with limited access to email. For urgent matters please contact …"
          disabled={!ooo.enabled}
          maxLength={1000}
        />
        <p className="text-[11px] text-muted-foreground mt-1">
          Up to 1,000 characters. Used by sequences and customer-facing replies that respect OOO.
        </p>
      </Section>

      {/* Save bar */}
      <div inert={!dirty ? true : undefined} className={cn(
        'sticky bottom-0 -mx-4 px-4 sm:-mx-6 sm:px-6 py-3 border-t border-border bg-background/80 backdrop-blur flex items-center justify-end gap-2 transition-opacity',
        dirty ? 'opacity-100' : 'opacity-0 pointer-events-none'
      )}>
        <button onClick={() => { if (original) setOoo(original); }} className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground">
          Discard
        </button>
        <button onClick={save} disabled={saving || !dirty}
          className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors">
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

const inp = 'w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500';

function Section({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card p-5 space-y-3">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Icon className="w-4 h-4 text-muted-foreground" />
        {title}
      </div>
      {children}
    </div>
  );
}

function ToggleRow({ label, desc, checked, onChange, disabled, danger }: {
  label: string; desc?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; danger?: boolean;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-4 py-1', disabled && 'opacity-50')}>
      <div className="min-w-0 flex-1">
        <p className={cn('text-sm font-medium', danger && checked && 'text-amber-700 dark:text-amber-400')}>{label}</p>
        {desc && <p className="text-xs text-muted-foreground mt-0.5">{desc}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors mt-0.5',
          checked ? (danger ? 'bg-amber-600' : 'bg-violet-600') : 'bg-muted',
          disabled && 'cursor-not-allowed'
        )}
      >
        <span className={cn('inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform',
          checked ? 'translate-x-5' : 'translate-x-1')} />
      </button>
    </div>
  );
}
