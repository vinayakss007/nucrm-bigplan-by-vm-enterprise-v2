/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useCallback } from 'react';
import { Mail, X, CheckCircle, Loader2 } from 'lucide-react';
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json';
import toast from 'react-hot-toast';
import { clientLogError } from '@/lib/client-logger';

export default function EmailVerifyBanner({ email }: { email: string; emailVerified?: boolean }) {
  const [dismissed, setDismissed] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [serverVerified, setServerVerified] = useState(false);

  const checkVerification = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await fetchJsonSafe<{ completed?: boolean }>('/api/tenant/onboarding/complete', { signal });
      if (result.status === 'ok' && !signal?.aborted && result.data.completed) {
        setServerVerified(true);
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return;
      clientLogError('email-verify-banner:check', e); // #4495: was bare console.error
    }
  }, []);

  useEffect(() => {
    const dismissedKey = `email_verify_dismissed_${email}`;
    if (localStorage.getItem(dismissedKey) === 'true') {
      setDismissed(true);
    }
    const controller = new AbortController();
    checkVerification(controller.signal);
    return () => controller.abort();
  }, [email, checkVerification]);

  if (dismissed || serverVerified) return null;

  const resend = async () => {
    setSending(true);
    try {
      const data = await fetchJsonOrThrow<{ email_failed?: boolean }>('/api/auth/resend-verification', { method: 'POST' });
      // #2126: HTTP 200 only says the verification row was written. `email_failed`
      // says whether a provider accepted the mail, and until now it was never read,
      // so a rejected send showed "Verification email sent!" forever.
      if (!data.email_failed) {
        setSent(true);
        setFailed(false);
        toast.success('Verification email sent!');
      } else {
        setSent(false);
        setFailed(true);
        toast.error('Could not deliver the email — try again or contact support.');
      }
    } catch (err) {
      setFailed(true);
      toast.error(err instanceof Error ? err.message : 'Could not send');
    } finally {
      setSending(false);
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    localStorage.setItem(`email_verify_dismissed_${email}`, 'true');
  };

  return (
    <div className="flex items-center gap-3 px-4 py-2.5 bg-amber-50 dark:bg-amber-950/20 border-b border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400 shrink-0">
      <Mail className="w-4 h-4 shrink-0" />
      <p className="flex-1 text-xs font-medium">
        Please verify your email address <span className="font-bold">{email}</span> to keep your account secure.
      </p>
      {sent ? (
        <span className="text-xs font-semibold text-emerald-600 flex items-center gap-1 shrink-0">
          <CheckCircle className="w-3.5 h-3.5" />Sent!
        </span>
      ) : (
        <button onClick={resend} disabled={sending}
          className={`text-xs font-semibold underline shrink-0 hover:opacity-70 disabled:opacity-50 flex items-center gap-1 ${failed ? 'text-red-600 dark:text-red-400' : ''}`}>
          {sending && <Loader2 className="w-3 h-3 animate-spin" />}
          {sending ? 'Sending...' : failed ? 'Not delivered — try again' : 'Resend email'}
        </button>
      )}
      <button onClick={handleDismiss} aria-label="Dismiss verification reminder" className="shrink-0 opacity-60 hover:opacity-100">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
