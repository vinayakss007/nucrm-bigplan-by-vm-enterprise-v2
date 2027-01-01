/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Same-origin relative redirect paths (#1213, CWE-601; finder2 #6).
 *
 * The one check for a user-supplied "send me here after login" value
 * (`?redirect=`, `?next=`, `returnTo`). Absolute links stored by the server
 * use lib/security/redirect-target.ts instead.
 *
 * A value is accepted only when ALL of these hold, for the raw string and for
 * every percent-decoded form of it (up to MAX_DECODE_ROUNDS):
 *   - it starts with exactly one `/`, and the second character is not `/` or `\`;
 *   - it contains no `\` and no ASCII control character (tab, LF, CR, ...).
 *     The WHATWG URL parser deletes tab/LF/CR, so `/\t/evil.com` resolves to
 *     `https://evil.com/`;
 *   - `new URL(value, origin)` keeps the origin unchanged.
 * The returned value is the resolved pathname + search + hash, so the caller
 * never redirects to a string the parser could read differently.
 */

/** Sentinel origin used when the caller does not pass the app's origin. */
const DEFAULT_ORIGIN = 'https://same-origin.invalid';
const MAX_LENGTH = 2048;
const MAX_DECODE_ROUNDS = 3;

const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

function hasUnsafeShape(value: string): boolean {
  if (!value.startsWith('/')) return true;
  const second = value.charAt(1);
  if (second === '/' || second === '\\') return true;
  if (value.includes('\\')) return true;
  return CONTROL_CHARS.test(value);
}

/**
 * Returns a safe same-origin path for `raw`, or `fallback` when `raw` is
 * missing or could leave the origin.
 */
export function safeRelativePath(
  raw: unknown,
  fallback: string,
  origin: string = DEFAULT_ORIGIN,
): string {
  if (typeof raw !== 'string' || raw === '' || raw.length > MAX_LENGTH) return fallback;

  // Check the raw value and each decoded layer: `%09`, `%0a`, `%0d`, `%2f%2f`
  // and `%5c` are refused once decoded, however many times they were encoded.
  let current = raw;
  for (let round = 0; round <= MAX_DECODE_ROUNDS; round++) {
    if (hasUnsafeShape(current)) return fallback;
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return fallback; // malformed escape: not a path we produced
    }
    if (decoded === current) break;
    if (round === MAX_DECODE_ROUNDS) return fallback; // still encoded: refuse
    current = decoded;
  }

  let base: URL;
  let resolved: URL;
  try {
    base = new URL(origin);
    resolved = new URL(raw, base);
  } catch {
    return fallback;
  }
  if (resolved.origin !== base.origin) return fallback;
  return resolved.pathname + resolved.search + resolved.hash;
}
