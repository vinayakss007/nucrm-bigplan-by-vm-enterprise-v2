/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/** Render 16 random bytes as a v4 UUID (sets the version/variant bits). */
export function uuidFromBytes(bytes: Uint8Array): string {
  const b = new Uint8Array(bytes.slice(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x40; // version 4
  b[8] = (b[8]! & 0x3f) | 0x80; // variant 10
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * `crypto.randomUUID()` exists only in secure contexts (HTTPS or localhost).
 * This app is also served over plain `http://` on an IP or LAN host, where it
 * is `undefined` and any render-time call throws
 * "TypeError: crypto.randomUUID is not a function" into the route error
 * boundary. `crypto.getRandomValues` IS available in insecure contexts, so
 * derive the v4 UUID from it instead of crashing the page.
 */
export function randomUUID(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  if (c && typeof c.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return uuidFromBytes(bytes);
  }
  // Last resort (tests/very old runtimes): not cryptographic, but these ids
  // only key UI rows and form line items.
  return uuidFromBytes(Uint8Array.from({ length: 16 }, () => Math.floor(Math.random() * 256)));
}
