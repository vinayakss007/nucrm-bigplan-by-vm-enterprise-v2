/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Connection pinning for `safeFetch` (DNS-rebinding fix).
 *
 * `safeFetch` resolves a hostname and checks every address before it fetches.
 * If `fetch` then resolved the hostname again on its own, a rebinding domain
 * (TTL 0) could answer a public IP to the check and 127.0.0.1 or
 * 169.254.169.254 to the connect. This module builds a per-request undici
 * dispatcher whose `connect.lookup` never touches DNS: it answers only the
 * addresses that were already vetted. The URL keeps the hostname, so the Host
 * header, TLS SNI and certificate validation still use the hostname.
 *
 * The dispatcher class is the `Agent` of the undici build that backs Node's
 * global `fetch` (read from undici's documented global-dispatcher symbol), so
 * no extra dependency is needed and the dispatcher always matches the `fetch`
 * it is passed to.
 */

import type { LookupAddress, LookupOptions } from 'node:dns';

/**
 * Symbols under which undici (including Node's bundled copy) stores its global
 * dispatcher. undici 8 (Node 26) keeps the real Agent under `.2` and puts a
 * compatibility wrapper under `.1`; undici 7 (Node 24) uses `.1` (and mirrors
 * it under `.2`). Check the newer one first.
 */
const GLOBAL_DISPATCHERS = [Symbol.for('undici.globalDispatcher.2'), Symbol.for('undici.globalDispatcher.1')];

/** The subset of undici's `Dispatcher` that `safeFetch` relies on. */
export interface PinnedDispatcher {
  close(): Promise<void>;
  destroy(): Promise<void>;
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

type AgentCtor = new (opts: {
  connect: { lookup: (hostname: string, options: LookupOptions, cb: LookupCallback) => void };
}) => PinnedDispatcher;

function normaliseHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
}

/**
 * Build the `lookup` function used for the TCP/TLS connect. It answers only
 * `hostname` and only with `addresses`; any other name is refused, so the
 * connect can never reach an address that was not checked.
 */
export function createPinnedLookup(hostname: string, addresses: readonly string[]) {
  const expected = normaliseHost(hostname);
  const entries: LookupAddress[] = addresses.map((address) => ({
    address,
    family: address.includes(':') ? 6 : 4,
  }));

  return (name: string, options: LookupOptions, cb: LookupCallback): void => {
    const wantedFamily = options?.family === 4 || options?.family === 6 ? options.family : 0;
    const usable = entries.filter((e) => wantedFamily === 0 || e.family === wantedFamily);
    if (normaliseHost(name) !== expected || usable.length === 0) {
      const err: NodeJS.ErrnoException = new Error(
        `SSRF guard: no vetted address for "${name}"`,
      );
      err.code = 'ENOTFOUND';
      cb(err, '', 0);
      return;
    }
    if (options?.all) {
      cb(null, usable);
      return;
    }
    cb(null, usable[0]!.address, usable[0]!.family);
  };
}

function resolveAgentCtor(): AgentCtor {
  // Touching a fetch global makes Node load its bundled undici, which installs
  // the default global dispatcher (an Agent) if none exists yet.
  void globalThis.Headers;
  const ctor = GLOBAL_DISPATCHERS
    .map((sym) => ((globalThis as Record<symbol, unknown>)[sym] as { constructor?: unknown } | undefined)?.constructor)
    .find((c): c is AgentCtor & { name?: string } => typeof c === 'function' && (c as { name?: string }).name === 'Agent');
  if (!ctor) {
    // Fail closed: without pinning the request would be open to DNS rebinding.
    throw new Error('SSRF guard: cannot build a pinned undici dispatcher for outbound fetch');
  }
  return ctor;
}

/**
 * Create a single-use dispatcher whose connections go only to `addresses`.
 * Pass it as `dispatcher` in the `fetch` init, and close it after the response.
 */
export function createPinnedDispatcher(
  hostname: string,
  addresses: readonly string[],
): PinnedDispatcher {
  const Agent = resolveAgentCtor();
  return new Agent({ connect: { lookup: createPinnedLookup(hostname, addresses) } });
}
