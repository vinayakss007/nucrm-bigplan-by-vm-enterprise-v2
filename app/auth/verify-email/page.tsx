/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import Link from 'next/link';
import { Suspense, useEffect, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { Zap, CheckCircle, XCircle, Loader2 } from 'lucide-react';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get('token');

  // #1328: verification via useMutation fired once on mount (was raw fetch +
  // AbortController + three useState flags). A missing token short-circuits
  // to the error panel without running the mutation.
  const verifyMutation = useMutation({
    mutationFn: async (t: string) => {
      // #3408: the canonical client throws on a refused verification (with the
      // server's message) instead of resolving a body the UI might treat as ok.
      return fetchJsonOrThrow<{ ok?: boolean; email?: string; error?: string }>(
        '/api/auth/verify-email',
        { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({token:t}) },
      );
    },
  });
  const firedRef = useRef(false);
  const statusRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (token && !firedRef.current) {
      firedRef.current = true;
      verifyMutation.mutate(token);
    }
  }, [token, verifyMutation]);

  const noToken = !token;
  const ok = verifyMutation.isSuccess && !!verifyMutation.data?.ok;
  const failed = noToken || verifyMutation.isError || (verifyMutation.isSuccess && !verifyMutation.data?.ok);
  const status: 'loading'|'success'|'error' = ok ? 'success' : failed ? 'error' : 'loading';
  const msg = noToken
    ? 'No verification token provided.'
    : verifyMutation.isError
      ? 'Verification failed. Please try again.'
      : ok
        ? verifyMutation.data?.email ?? 'Your email address'
        : verifyMutation.data?.error ?? 'Verification failed. Please try again.';

  // #4214: announce significant state changes and move focus to a logical
  // heading. No timer/navigation fires without user control, and nothing needs
  // cancellation on unmount because no timers are scheduled.
  useEffect(() => {
    if (status !== 'loading') {
      statusRef.current?.focus();
    }
  }, [status]);

  return (
    <div className="min-h-dvh bg-gradient-to-br from-violet-50 via-white to-indigo-50 dark:from-slate-950 dark:via-slate-900 dark:to-violet-950 flex items-center justify-center p-4">
      <div className="text-center max-w-sm w-full">
        <div className="inline-flex items-center gap-2.5 mb-8">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-violet-600 to-indigo-600 flex items-center justify-center">
            <Zap className="w-5 h-5 text-white" strokeWidth={2.5} />
          </div>
          <span className="text-2xl font-bold bg-gradient-to-r from-violet-700 to-indigo-600 bg-clip-text text-transparent">NuCRM</span>
        </div>
        <div
          className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-100 dark:border-slate-800 p-5 sm:p-8"
          role={status === 'error' ? 'alert' : 'status'}
          aria-live={status === 'error' ? 'assertive' : 'polite'}
          aria-atomic="true"
        >
          {status === 'loading' && <>
            <Loader2 className="w-12 h-12 text-violet-600 mx-auto mb-4 animate-spin" aria-hidden="true" />
            <p className="font-semibold">Verifying your email...</p>
          </>}
          {status === 'success' && <>
            <CheckCircle className="w-12 h-12 text-emerald-500 mx-auto mb-4" aria-hidden="true" />
            <h1 ref={statusRef} tabIndex={-1} className="text-xl font-bold mb-2 focus:outline-none">Email verified!</h1>
            <p className="text-sm text-muted-foreground mb-4">{msg} is now verified.</p>
            <Link href="/tenant/dashboard" className="block w-full py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 transition-colors">Continue to dashboard</Link>
          </>}
          {status === 'error' && <>
            <XCircle className="w-12 h-12 text-red-500 mx-auto mb-4" aria-hidden="true" />
            <h1 ref={statusRef} tabIndex={-1} className="text-xl font-bold mb-2 focus:outline-none">Verification failed</h1>
            <p className="text-sm text-muted-foreground mb-4">{msg}</p>
            <Link href="/auth/login" className="block w-full py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 transition-colors">Back to Login</Link>
          </>}
        </div>
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={
      <div className="min-h-dvh bg-gradient-to-br from-violet-50 via-white to-indigo-50 dark:from-slate-950 dark:via-slate-900 dark:to-violet-950 flex items-center justify-center p-4">
        <div className="text-center">
          <Loader2 className="w-12 h-12 text-violet-600 mx-auto mb-4 animate-spin" />
          <p className="font-semibold">Loading...</p>
        </div>
      </div>
    }>
      <VerifyEmailContent />
    </Suspense>
  );
}
