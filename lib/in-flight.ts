/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Single-flight for identical concurrent async work (#4594/#4593).
 *
 * A dashboard mount fans out ~13 widget requests carrying the same session
 * token. Each one re-validates the same cached auth context with its own
 * `BEGIN … COMMIT` on its own pinned connection, and every one of those
 * transactions holds a pool connection for several round trips. When the pool
 * is busy, the BEGINs that cannot get a connection die with "timeout exceeded
 * when trying to connect" — the auto-filed widget errors.
 *
 * `shareInFlight` lets overlapping callers with the same key await ONE run of
 * the work instead. It is deliberately not a cache: the entry is removed as
 * soon as the shared run settles, so the next caller after that always runs
 * fresh work. Callers must pass work whose result is safe to share for the
 * lifetime of the overlap (the auth context already is shared for minutes via
 * the request-context cache).
 */
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Return the in-flight run for `key`, or start `run` and share its result with
 * every caller that arrives before it settles. Rejections are shared too and
 * clear the entry, so a later caller retries instead of inheriting the error.
 */
export function shareInFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;

  const shared = run().finally(() => {
    // Only clear our own entry: a later run for the same key must not be
    // deleted by an earlier one settling after it.
    if (inFlight.get(key) === shared) inFlight.delete(key);
  });
  inFlight.set(key, shared);
  return shared;
}
