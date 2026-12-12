/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatCurrency(amount: number | string): string {
  const num = typeof amount === 'string' ? parseFloat(amount) : amount
  if (isNaN(num)) return '$0'
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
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
 * existing error handling already renders as a failure state. Raw fetch
 * sites outside these helpers carry their own AbortSignal.timeout — the
 * two presigned-storage upload PUTs are the deliberate exception.
 */
export function withDefaultTimeoutSignal(options: RequestInit): RequestInit {
  if (options.signal) return options;
  if (typeof FormData !== 'undefined' && options.body instanceof FormData) return options;
  if (typeof Blob !== 'undefined' && options.body instanceof Blob) return options;
  return { ...options, signal: AbortSignal.timeout(30_000) };
}

export async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('X-CSRF-Token')) {
    const token = getCsrfToken();
    if (token) headers.set('X-CSRF-Token', token);
  }
  return fetch(url, withDefaultTimeoutSignal({ ...options, headers }));
}
