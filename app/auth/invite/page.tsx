/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import Link from 'next/link';
import { useState, useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle, AlertTriangle, Loader2, Mail } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { useApiQuery } from '@/lib/query/client';
import { getInviteView, inviteErrorMessage, inviteWelcomeMessage, type InviteDetailsLike } from '@/lib/auth/invite-view';

type Invitation = InviteDetailsLike;

function AcceptInviteContent() {
  const params = useSearchParams();
  const token = params.get('token');
  const router = useRouter();
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [isLoggedIn, setIsLoggedIn] = useState(false);

  const { data, isLoading, error: queryError, refetch } = useApiQuery<Invitation & { error?: string; isLoggedIn?: boolean }>(
    ['invite-details', token],
    '/api/auth/invite-details',
    { enabled: !!token, retry: false },
    token ? { 'x-invite-token': token } : undefined,
  );

  // #2294: derive the view synchronously instead of only via effect-set state,
  // so a missing/invalid token never paints the join form (SSR included) and
  // the CTA can never interpolate "undefined". `resolvedInvitation` comes from
  // the query data directly so a valid invite skips the invalid state during
  // the one frame before the seeding effect runs.
  /* #2872: `getInviteView` turns any bound error into the "Invitation Invalid"
     screen, and a revalidation that rejects keeps the resolved invitation in
     `data`. A re-check that never reached the server is not the server changing
     its mind about the invitation — only an answer (a 400/404 that carries its
     own message, see `inviteErrorMessage`) may take a readable invitation off
     the screen. Anything else keeps the form and says out loud which read the
     visitor is looking at. */
  const answered = Boolean((queryError as { info?: unknown } | null)?.info);
  const unrefreshed = Boolean(queryError) && Boolean(data) && !answered;
  const reason = queryError?.message || 'no response from the server';
  const resolvedInvitation = data && !data.error ? data : null;
  const lookupError = unrefreshed ? data?.error ?? '' : queryError ? inviteErrorMessage(queryError) : data?.error ?? '';
  const view = getInviteView({ token, loading: isLoading, invitation: resolvedInvitation, error: lookupError });

  useEffect(() => {
    if (token && data && !data.error) { setInvitation(data); setIsLoggedIn(!!data.isLoggedIn); }
  }, [token, data]);

  const accept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invitation) return;
    setAccepting(true);

    // #3408: both writes go through the canonical client, which throws on a
    // refusal with the server's message. The whole flow is wrapped so a
    // network failure or a refused signup/accept reports the real reason and
    // always clears the `accepting` flag — previously a thrown fetch left the
    // button stuck with no feedback.
    try {
      if (!isLoggedIn) {
        await fetchJsonOrThrow('/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: invitation.email, password, full_name: name, workspace_name: '__invite__' }),
        });
      }

      const accepted = await fetchJsonOrThrow<{ requires_2fa_enrollment?: boolean }>('/api/auth/accept-invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      // #5303: this workspace requires 2FA and the account has none yet.
      if (accepted?.requires_2fa_enrollment) {
        toast.success('Invitation accepted. This workspace requires two-factor sign-in; set it up now.');
        router.push('/auth/two-factor-setup');
        return;
      }
      toast.success(inviteWelcomeMessage(invitation));
      router.push('/tenant/dashboard');
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to accept invitation');
      setAccepting(false);
    }
  };

  if (view.state === 'loading') return <div className="min-h-dvh flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-violet-600" /></div>;
  if (view.state === 'invalid') return (
    <div className="min-h-dvh flex items-center justify-center p-4">
      <div className="text-center space-y-4">
        <div className="w-16 h-16 rounded-full bg-red-100 dark:bg-red-950/30 flex items-center justify-center mx-auto"><AlertTriangle className="w-7 h-7 text-red-500" /></div>
        <h1 className="text-xl font-bold">Invitation Invalid</h1>
        <p className="text-muted-foreground">{view.message}</p>
        <Link href="/auth/login" className="inline-flex items-center px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-medium hover:bg-violet-700">Go to Login</Link>
      </div>
    </div>
  );

  const accent = view.invitation.primary_color || '#7c3aed';
  const inp = "w-full px-3.5 py-2.5 rounded-xl border border-border bg-background text-sm font-medium focus:outline-none focus:ring-2 focus:ring-violet-500 placeholder:text-muted-foreground";

  return (
    <div className="min-h-dvh bg-gradient-to-br from-slate-50 to-slate-100 dark:from-slate-950 dark:to-slate-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        {unrefreshed && (
          <div role="alert" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
            Could not re-check this invitation: {reason}. The details on this page come from the read
            that did answer, so the invitation is still good — only the re-check failed.
            <button type="button" onClick={() => void refetch()} className="block mt-1 underline font-medium">Re-check</button>
          </div>
        )}
        <div className="text-center mb-8">
          <div className="w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-3 text-white text-xl font-bold shadow-lg" style={{ background: accent }}>
            {view.avatarInitial}
          </div>
          <h1 className="text-2xl font-bold">{view.workspaceName}</h1>
          <p className="text-muted-foreground mt-1">You've been invited to join</p>
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-8">
          <div className="flex items-center gap-3 p-3 rounded-xl mb-5" style={{ background: accent + '15', border: `1px solid ${accent}30` }}>
            <Mail className="w-5 h-5 shrink-0" style={{ color: accent }} />
            <div>
              <p className="text-sm font-medium">{view.invitation.email}</p>
              <p className="text-xs text-muted-foreground">Invited as <strong className="capitalize">{view.invitation.role_slug?.replace('_',' ')}</strong></p>
            </div>
          </div>
          <form method="post" onSubmit={accept} className="space-y-4">
            {!isLoggedIn && (
              <>
                <div><label htmlFor="invite-full-name" className="block text-sm font-medium mb-1.5">Your Full Name</label><input id="invite-full-name" name="full_name" autoComplete="name" required value={name} onChange={e=>setName(e.target.value)} placeholder="Jane Smith" className={inp}/></div>
                <div><label htmlFor="invite-password" className="block text-sm font-medium mb-1.5">Create Password</label><input id="invite-password" name="password" autoComplete="new-password" type="password" required value={password} onChange={e=>setPassword(e.target.value)} minLength={12} placeholder="12+ chars, uppercase, number, special" className={inp}/></div>
              </>
            )}
            {isLoggedIn && (
              <div className="flex items-center gap-3 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                <CheckCircle className="w-5 h-5 text-emerald-500 shrink-0" />
                <p className="text-sm text-emerald-700 dark:text-emerald-400">You're already signed in. Click below to join the workspace.</p>
              </div>
            )}
            <button type="submit" disabled={accepting}
              className="w-full py-3 rounded-xl text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
              style={{ background: accent }}>
              {accepting && <Loader2 className="w-4 h-4 animate-spin" />}
              {accepting ? 'Joining...' : view.joinLabel}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export default function AcceptInvitePage() {
  return (
    <Suspense fallback={
      <div className="min-h-dvh flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-violet-600" /></div>
    }>
      <AcceptInviteContent />
    </Suspense>
  );
}
