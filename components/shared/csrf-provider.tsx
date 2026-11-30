/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useEffect } from 'react';
import { clientLogError } from '@/lib/client-logger';

function getCsrfToken(): string | null {
  const match = document.cookie.match(/(?:^|;\s*)nucrm_csrf_token=([^;]+)/);
  return match ? match[1] ?? null : null;
}

function shouldAttachCsrf(url: string, method: string): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) return false;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

// Module-level deduplication: coalesce concurrent CSRF refresh calls
let refreshPromise: Promise<void> | null = null;

function refreshCsrfToken(originalFetch: typeof globalThis.fetch): Promise<void> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = originalFetch('/api/auth/csrf-token', { credentials: 'same-origin' })
    .then(() => {})
    .finally(() => { refreshPromise = null; });
  return refreshPromise;
}

/** Distinguishable from an authorization 403: the security token itself could not be refreshed. */
export class CsrfRefreshError extends Error {
  constructor(message = 'Security token could not be refreshed. Please retry the request.') {
    super(message);
    this.name = 'CsrfRefreshError';
  }
}

export function createCsrfFetch(originalFetch: typeof globalThis.fetch): typeof globalThis.fetch {
  return function csrfFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET');

    if (shouldAttachCsrf(url, method ?? 'GET')) {
      const token = getCsrfToken();
      if (token) {
        return performFetchWithToken(originalFetch, input, init, token);
      }
      return refreshCsrfToken(originalFetch).then(() => {
        const freshToken = getCsrfToken();
        if (freshToken) return performFetchWithToken(originalFetch, input, init, freshToken);
        throw new CsrfRefreshError();
      }).catch((err: unknown) => {
        if (err instanceof CsrfRefreshError) throw err;
        clientLogError('csrf:recovery-fetch', err);
        throw new CsrfRefreshError();
      });
    }
    return originalFetch(input, init);
  };
}

export default function CsrfProvider() {
  useEffect(() => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = createCsrfFetch(originalFetch);
    return () => {
      globalThis.fetch = originalFetch;
    };
  }, []);

  return null;
}

function performFetchWithToken(
  originalFetch: typeof globalThis.fetch,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  token: string
): Promise<Response> {
  const existingHeaders = init?.headers;
  const headers = new Headers();
  if (existingHeaders instanceof Headers) {
    existingHeaders.forEach((v, k) => headers.set(k, v));
  } else if (Array.isArray(existingHeaders)) {
    existingHeaders.forEach(([k, v]) => headers.set(k, v));
  } else if (existingHeaders && typeof existingHeaders === 'object') {
    Object.entries(existingHeaders).forEach(([k, v]) => headers.set(k, v as string));
  }
  if (input instanceof Request) {
    input.headers.forEach((v, k) => {
      if (!headers.has(k)) headers.set(k, v);
    });
  }
  if (!headers.has('X-CSRF-Token')) {
    headers.set('X-CSRF-Token', token);
  }
  return originalFetch(input, { ...init, headers });
}
