/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Client-safe text for a failed outbound test delivery (API audit M1).
 *
 * The integration and webhook "Send test" routes returned `err.message` from
 * `safeFetch`. That text is undici's connect error (`connect ECONNREFUSED
 * 10.0.3.7:443`, `getaddrinfo ENOTFOUND db.internal`) or the SSRF guard's
 * reason (`host "x" resolves to a private network`), which tells a caller how
 * the server's own network looks. The caller gets a fixed message per failure
 * class; the detail stays in the server log.
 *
 * Matched by `name`, not `instanceof`, so the classifier works when the SSRF
 * module is mocked or bundled twice.
 */
export const OUTBOUND_BLOCKED_MESSAGE =
  'Outbound request blocked: the URL must point to a public http(s) address';
export const OUTBOUND_TIMEOUT_MESSAGE = 'The endpoint did not respond in time';
export const OUTBOUND_FAILED_MESSAGE = 'Could not connect to the endpoint';

export function outboundErrorMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'SsrfBlockedError') return OUTBOUND_BLOCKED_MESSAGE;
  if (name === 'TimeoutError' || name === 'AbortError') return OUTBOUND_TIMEOUT_MESSAGE;
  return OUTBOUND_FAILED_MESSAGE;
}
