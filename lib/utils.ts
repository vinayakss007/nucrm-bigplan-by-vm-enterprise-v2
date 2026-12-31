/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"
import { DEFAULT_CURRENCY, normalizeCurrencyCode } from '@/lib/currency'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Whole-unit money display. `currency` defaults to USD, which is right for
 * NuCRM's own plan billing (superadmin and the tenant's subscription pages);
 * CRM data (deals, pipeline, forecasts) passes the workspace currency from
 * useWorkspaceCurrency() so a EUR workspace does not see dollars.
 */
export function formatCurrency(amount: number | string, currency: string = DEFAULT_CURRENCY): string {
  const parsed = typeof amount === 'string' ? parseFloat(amount) : amount
  const num = Number.isNaN(parsed) ? 0 : parsed
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: normalizeCurrencyCode(currency) ?? DEFAULT_CURRENCY,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(num)
}

export function formatDate(date: string | Date | null | undefined): string {
  if (date == null) return '—'
  const d = typeof date === 'string' ? new Date(date) : date
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

export function formatDateTimeShort(date: string | Date | null | undefined): string {
  if (date == null) return '—'
  const d = typeof date === 'string' ? new Date(date) : date
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatRelativeTime(date: string | Date | null | undefined): string {
  if (date == null) return '—'
  const d = typeof date === 'string' ? new Date(date) : date
  if (isNaN(d.getTime())) return '—'

  const now = new Date()
  const diffMs = now.getTime() - d.getTime()
  const diffSecs = Math.floor(diffMs / 1000)
  const diffMins = Math.floor(diffSecs / 60)
  const diffHours = Math.floor(diffMins / 60)
  const diffDays = Math.floor(diffHours / 24)
  const diffWeeks = Math.floor(diffDays / 7)
  const diffMonths = Math.floor(diffDays / 30)
  const diffYears = Math.floor(diffDays / 365)

  if (diffSecs < 120) return 'just now'
  if (diffMins < 60) return `${diffMins}m ago`
  if (diffHours < 24) return `${diffHours}h ago`
  if (diffDays < 7) return `${diffDays}d ago`
  if (diffWeeks < 4) return `${diffWeeks}w ago`
  if (diffMonths < 12) return `${diffMonths}mo ago`
  return `${diffYears}y ago`
}

export function getInitials(name: string): string {
  if (!name || !name.trim()) return '?'
  const parts = name.trim().split(' ')
  if (parts.length === 1) return parts[0]!.charAt(0).toUpperCase()
  return (parts[0]!.charAt(0) + parts[parts.length - 1]!.charAt(0)).toUpperCase()
}

 
 
export function toSnakeCase<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
 
 
  if (Array.isArray(obj)) return obj.map(toSnakeCase) as unknown as T;
  if (typeof obj !== 'object') return obj;
 
 
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    const snakeKey = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
    result[snakeKey] = value !== null && typeof value === 'object' && !(value instanceof Date) ? toSnakeCase(value) : value;
  }
  return result as T;
}

export function getCsrfToken(): string | null {
  // Client modules are still SSR-prerendered by Next.js; outside a DOM there
  // is no cookie to read (and no token to send), so this must not throw.
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)nucrm_csrf_token=([^;]+)/);
  return match ? match[1] ?? null : null;
}

/**
 * Give a client fetch a deadline unless the caller already carries a signal
 * or is uploading a body whose duration is the user's, not the network's.
 *
 * A hung API call otherwise hangs forever: panels keep spinners, submit
 * locks never release, and the failure states the UI built for errors are
 * never reached because no error ever arrives. 30s is far beyond any JSON
 * round-trip this app makes and far below "stuck". FormData/Blob bodies are
 * exempt — a large upload on a slow link must not be aborted by a policy
 * meant for JSON calls; callers doing those pass their own signal if they
 * want one. A timeout abort surfaces as a `TimeoutError`, which callers'
 * existing error handling already renders as a failure state.
 */
export function withDefaultTimeoutSignal(options: RequestInit): RequestInit {
  if (options.signal) return options;
  if (typeof FormData !== 'undefined' && options.body instanceof FormData) return options;
  if (typeof Blob !== 'undefined' && options.body instanceof Blob) return options;
  return { ...options, signal: AbortSignal.timeout(30_000) };
}

export async function apiFetch(url: string, options: RequestInit = {}, opts: { timeout?: boolean } = {}): Promise<Response> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('X-CSRF-Token')) {
    const token = getCsrfToken();
    if (token) headers.set('X-CSRF-Token', token);
  }
  const finalOptions = { ...options, headers };
  // `timeout: false` is for a long-running response (the selective-restore SSE
  // stream): the 30s default aborted it while the server kept restoring (#4985).
  return fetch(url, opts.timeout === false ? finalOptions : withDefaultTimeoutSignal(finalOptions));
}

/**
 * `<input type="datetime-local">` values (`2026-12-12T10:30`, no timezone) to
 * the strict ISO form the API schemas require (`z.string().datetime()`).
 *
 * Sending the raw input value always failed validation — the input can
 * never produce the offset/Z suffix `.datetime()` demands — so meeting
 * creation from the UI 400'd on every submit. `new Date(value)` parses the
 * input as LOCAL wall time (the value has no offset), and toISOString()
 * converts that instant to UTC — the wall time the user picked is the
 * wall time they meant. Empty/invalid input maps to undefined so required
 * fields fail schema validation with a readable error instead of "Invalid
 * Date" reaching the wire.
 */
export function localInputToIso(value: string): string | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Inverse of localInputToIso for refilling a datetime-local input from a stored ISO instant. */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ── Navigation ────────────────────────────────────────────────
/**
 * What a Back control should do (#4701).
 *
 * `history.back()` on the first entry of a tab does nothing, so a detail page
 * opened from a shared link or a fresh tab leaves the user stuck. The guidance
 * is to keep Back's browser semantics when there is somewhere to go, and use a
 * known parent route when there is not.
 */
export function backTarget(historyLength: number): 'back' | 'fallback' {
  return historyLength > 1 ? 'back' : 'fallback';
}

/** Go back when there is an earlier entry; otherwise navigate to the parent. */
export function goBackOr(fallback: string): void {
  if (typeof window === 'undefined') return;
  if (backTarget(window.history.length) === 'back') window.history.back();
  else window.location.assign(fallback);
}
