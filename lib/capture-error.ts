/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useEffect, useRef } from 'react';

let sentryPromise: Promise<typeof import("@sentry/nextjs") | null> | null = null;

function getSentry() {
  if (!sentryPromise) {
    sentryPromise = import('@sentry/nextjs').catch(() => null);
  }
  return sentryPromise;
}

/** Reports per page load. A render loop must not flood /api/errors/client. */
const MAX_SERVER_REPORTS = 5;
const reported = new Set<string>();

/**
 * Record the error in `error_logs` so it shows on /superadmin/errors even when
 * Sentry is not configured. Fire-and-forget: a failed report (logged out, rate
 * limited, offline) is dropped and never reported again, so it cannot loop.
 */
function reportToServer(error: unknown, context: string): void {
  if (typeof window === 'undefined') return;
  const message = error instanceof Error ? error.message : String(error);
  const key = `${context}|${message}`;
  if (reported.has(key) || reported.size >= MAX_SERVER_REPORTS) return;
  reported.add(key);
  const digest = (error as { digest?: unknown } | null)?.digest;
  void import('./fetch-json')
    .then(({ fetchJsonSafe }) =>
      fetchJsonSafe('/api/errors/client', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          message: (message || 'Unknown client error').slice(0, 1000),
          stack: error instanceof Error ? error.stack?.slice(0, 4000) : undefined,
          context: context.slice(0, 100),
          digest: typeof digest === 'string' ? digest.slice(0, 100) : undefined,
          path: window.location.pathname.slice(0, 500),
        }),
      }),
    )
    .catch(() => undefined);
}

export function captureError(error: unknown, context?: string) {
  console.error(context ? `[${context}]` : '[error]', error);
  reportToServer(error, context || 'app');
  getSentry().then((Sentry) => {
    if (Sentry) Sentry.captureException(error, { tags: { context: context || 'app' } });
  });
}


export function useCaptureError(error: Error | null, context?: string) {
  const captured = useRef(false);
  useEffect(() => {
    if (!error || captured.current) return;
    captured.current = true;
    captureError(error, context);
  }, [error, context]);
}
