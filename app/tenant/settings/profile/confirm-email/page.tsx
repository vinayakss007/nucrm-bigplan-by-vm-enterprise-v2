/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import Link from 'next/link';
import { Suspense } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { CheckCircle, Loader2, Mail, XCircle } from 'lucide-react';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

/**
 * The link mailed to a new address by PATCH /api/user/profile opens here
 * (lib/auth/email-change.ts). The change applies only when the signed-in
 * account holder presses the button; opening the link alone changes nothing.
 */
function ConfirmEmailChange() {
  const token = useSearchParams().get('token');
  const confirm = useMutation({
    mutationFn: (t: string) => fetchJsonOrThrow<{ ok: boolean; email: string }>('/api/user/profile/confirm-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: t }),
    }),
  });

  return (
    <div className="max-w-md mx-auto mt-12 p-6 rounded-2xl border border-border bg-card text-center" role="status" aria-live="polite">
      {!token ? (
        <>
          <XCircle className="w-10 h-10 text-red-500 mx-auto mb-3" aria-hidden="true" />
          <h1 className="text-lg font-bold mb-2">No confirmation token</h1>
          <p className="text-sm text-muted-foreground">Open the link from the email sent to your new address.</p>
        </>
      ) : confirm.isSuccess ? (
        <>
          <CheckCircle className="w-10 h-10 text-emerald-500 mx-auto mb-3" aria-hidden="true" />
          <h1 className="text-lg font-bold mb-2">Email changed</h1>
          <p className="text-sm text-muted-foreground mb-4">Your account now uses {confirm.data.email}. Your other sessions were signed out.</p>
          <Link href="/tenant/settings/profile" className="text-sm font-semibold text-violet-600 hover:text-violet-700">Back to your profile</Link>
        </>
      ) : (
        <>
          <Mail className="w-10 h-10 text-violet-600 mx-auto mb-3" aria-hidden="true" />
          <h1 className="text-lg font-bold mb-2">Confirm your new email address</h1>
          <p className="text-sm text-muted-foreground mb-4">Your account switches to the new address and signs out your other sessions.</p>
          {confirm.isError && <p className="text-sm text-red-600 mb-3" role="alert">{confirm.error.message}</p>}
          <button
            type="button"
            onClick={() => confirm.mutate(token)}
            disabled={confirm.isPending}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50"
          >
            {confirm.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            Confirm email change
          </button>
        </>
      )}
    </div>
  );
}

export default function ConfirmEmailChangePage() {
  return (
    <Suspense fallback={null}>
      <ConfirmEmailChange />
    </Suspense>
  );
}
