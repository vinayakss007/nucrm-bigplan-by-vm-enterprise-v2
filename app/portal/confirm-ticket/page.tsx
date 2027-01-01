/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Loader2, MailCheck } from 'lucide-react';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

/**
 * Landing page of the link mailed for an anonymous support request (finder3 #12).
 * Confirming is a button press, not the page load: mail scanners open links, and a
 * confirmation they could trigger would prove nothing about the mailbox owner.
 */
function ConfirmInner() {
  const token = useSearchParams().get('token') ?? '';
  const confirm = useMutation({
    mutationFn: () => fetchJsonOrThrow<{ data?: { confirmed?: boolean } }>('/api/public/tickets/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
  });

  if (confirm.isSuccess) {
    return (
      <div role="status" className="text-center space-y-2">
        <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
        <h1 className="text-lg font-semibold">Request confirmed</h1>
        <p className="text-sm text-muted-foreground">The team has your request and will reply by email.</p>
      </div>
    );
  }

  return (
    <div className="text-center space-y-3">
      <MailCheck className="w-8 h-8 text-violet-600 mx-auto" />
      <h1 className="text-lg font-semibold">Confirm your support request</h1>
      <p className="text-sm text-muted-foreground">Press the button to confirm that you sent this request.</p>
      {!token ? (
        <p role="alert" className="text-sm text-red-600">This link is missing its confirmation code.</p>
      ) : (
        <button
          onClick={() => confirm.mutate()}
          disabled={confirm.isPending}
          className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50"
        >
          {confirm.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
          Confirm my request
        </button>
      )}
      {confirm.isError && (
        <p role="alert" className="text-sm text-red-600">{confirm.error.message || 'Could not confirm the request'}</p>
      )}
    </div>
  );
}

export default function ConfirmTicketPage() {
  return (
    <div className="max-w-md mx-auto mt-16 rounded-2xl border border-border bg-card p-8">
      <Suspense fallback={<Loader2 className="w-5 h-5 animate-spin mx-auto" />}>
        <ConfirmInner />
      </Suspense>
    </div>
  );
}
