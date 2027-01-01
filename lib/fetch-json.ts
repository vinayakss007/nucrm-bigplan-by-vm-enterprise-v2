/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Shared client-side fetch → JSON data layer (#2231).
 *
 * Before this existed, list/header UIs called raw `fetch()` + `res.json()`
 * with no `res.ok` check and no try/catch, so:
 *   - a 500 replying `{ "error": "..." }` was read as `{ data: [] }` and
 *     rendered as a FALSE-EMPTY state (0 deals / no results / 0 members),
 *   - an HTML error page made `res.json()` reject, freezing spinners
 *     (`searching` stuck `true`) until a full reload,
 *   - racing per-keystroke fetches let stale responses clobber newer ones.
 *
 * `fetchJsonSafe` gives every consumer ONE contract that separates the three
 * outcomes — success, error, and cancellation — and never throws, so callers
 * can always clear their loading flag and keep prior data on failure.
 */
import { isAbortError } from './view-state';
import { getCsrfToken, withDefaultTimeoutSignal } from './utils';

export type FetchJsonResult<T> =
  | { status: 'ok'; data: T }
  | { status: 'error'; statusCode: number | null; message: string; code?: string; details?: unknown }
  | { status: 'aborted' };

/**
 * H3 audit: a PATCH carrying `expectedUpdatedAt` lost the race — someone else
 * saved the record after this client loaded it. Thrown by
 * {@link fetchJsonOrThrow} for a 409 with code `CONCURRENCY_CONFLICT`, so the
 * UI can say so and offer a reload instead of showing a generic failure.
 * `current` is the record as it is now, when the server sent it.
 */
export class RecordConflictError extends Error {
  override name = 'RecordConflictError';
  readonly current: Record<string, unknown> | null;

  constructor(message: string, current: Record<string, unknown> | null) {
    super(message);
    this.current = current;
  }
}

/**
 * The optimistic-lock token for a record PATCH: the `updated_at` the form was
 * loaded from. Spread it into the body; a missing value sends nothing, which
 * keeps the server's old unguarded behaviour.
 */
export function expectedVersion(updatedAt: string | Date | null | undefined): { expectedUpdatedAt?: string } {
  if (!updatedAt) return {};
  const date = updatedAt instanceof Date ? updatedAt : new Date(updatedAt);
  return Number.isNaN(date.getTime()) ? {} : { expectedUpdatedAt: date.toISOString() };
}

/**
 * #4492: attach the CSRF token HERE, centrally, for same-origin mutating
 * API calls — the same rule `apiFetch` (lib/utils) applies. Before this,
 * ~700 call sites through this helper sent no token of their own and relied
 * solely on CsrfProvider's global `fetch` monkey-patch
 * (components/shared/csrf-provider.tsx): any request issued before that
 * provider's effect ran (child effects fire first) or after it restored the
 * original fetch went out token-less and was refused by the proxy. The
 * provider patch stays as the safety net for raw-`fetch` callers (and for
 * its refresh-and-retry when the cookie is missing); it respects a header
 * already set here. Caller-supplied `X-CSRF-Token` always wins.
 */
function withCsrfHeader(url: string, init: RequestInit): RequestInit {
  const method = (init.method ?? 'GET').toUpperCase();
  if (!method || method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return init;
  if (typeof window === 'undefined') return init;
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.origin !== window.location.origin || !parsed.pathname.startsWith('/api/')) return init;
  } catch {
    return init;
  }
  const headers = new Headers(init.headers);
  if (headers.has('X-CSRF-Token')) return init;
  const token = getCsrfToken();
  if (!token) return init;
  headers.set('X-CSRF-Token', token);
  return { ...init, headers };
}

/** The `{ ok:false, error:{ code, details } }` parts of a failure body, if any. */
function failurePartsFromBody(body: unknown): { code?: string; details?: unknown } {
  if (!body || typeof body !== 'object') return {};
  const error = (body as Record<string, unknown>)['error'];
  if (!error || typeof error !== 'object') return {};
  const record = error as Record<string, unknown>;
  return {
    ...(typeof record['code'] === 'string' ? { code: record['code'] } : {}),
    ...(record['details'] !== undefined ? { details: record['details'] } : {}),
  };
}

/** Extract a human-readable error message from a JSON error body, if any. */
function messageFromBody(body: unknown): string | null {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    // #3408 PR-5B: the canonical failure body is { ok:false, error:{ code,
    // message } }. Read the structured error before the legacy bare string so
    // both shapes surface their message instead of a generic status line.
    const error = record['error'];
    if (error && typeof error === 'object') {
      const message = (error as Record<string, unknown>)['message'];
      if (typeof message === 'string' && message) return message;
    }
    for (const key of ['error', 'message']) {
      if (typeof record[key] === 'string' && record[key]) return record[key] as string;
    }
  }
  return null;
}

/**
 * `fetch` + JSON with an explicit, non-throwing outcome discriminator.
 *
 * - Non-2xx → `{ status: 'error' }` with the server's `error`/`message` when
 *   present, never a silently-swallowed empty body.
 * - Unparseable body (e.g. an HTML gateway page) → also `{ status: 'error' }`.
 * - Network failure → `{ status: 'error', statusCode: null }`.
 * - Abort (newer request superseded this one) → `{ status: 'aborted' }` so
 *   callers can skip state writes instead of rendering stale/racing results.
 */
export async function fetchJsonSafe<T = unknown>(
  url: string,
  init: RequestInit = {},
): Promise<FetchJsonResult<T>> {
  let res: Response;
  try {
    // Deadline by default (caller signal wins; uploads exempt) — a hung
    // upstream must become an `error` outcome, not a spinner that never
    // resolves. The timeout's TimeoutError is not an AbortError, so it
    // lands in the error branch below rather than `aborted`. CSRF attach
    // (#4492) composes underneath: withCsrfHeader spreads init, preserving
    // any caller signal for the deadline wrapper to honor.
    res = await fetch(url, withDefaultTimeoutSignal(withCsrfHeader(url, init)));
  } catch (err) {
    if (isAbortError(err)) return { status: 'aborted' };
    return { status: 'error', statusCode: null, message: 'Network error — the request could not be completed.' };
  }
  // Body may hold a JSON error envelope even on non-2xx — try to read it,
  // tolerate HTML/garbage (a 500 page must never reject out of this helper).
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  if (init.signal?.aborted) return { status: 'aborted' };
  if (!res.ok) {
    return {
      status: 'error',
      statusCode: res.status,
      message: messageFromBody(body) ?? `Request failed with status ${res.status}.`,
      ...failurePartsFromBody(body),
    };
  }
  if (body === undefined) {
    return { status: 'error', statusCode: res.status, message: 'The server returned an invalid response.' };
  }
  return { status: 'ok', data: body as T };
}

/**
 * #3408: mutations that must succeed use this instead of ignoring the
 * response. Same parsing/error extraction as fetchJsonSafe, but a refused
 * write throws instead of resolving — so onError fires with the server's
 * message and the UI cannot reload as if the write landed.
 */
export async function fetchJsonOrThrow<T>(url: string, init?: RequestInit): Promise<T> {
  const result = await fetchJsonSafe<T>(url, init);
  if (result.status === 'ok') return result.data;
  if (result.status === 'error' && result.statusCode === 409 && result.code === 'CONCURRENCY_CONFLICT') {
    const details = result.details as { current?: unknown } | undefined;
    const current = details?.current && typeof details.current === 'object'
      ? (details.current as Record<string, unknown>)
      : null;
    throw new RecordConflictError(result.message, current);
  }
  throw new Error(result.status === 'aborted' ? 'Request aborted' : result.message);
}
