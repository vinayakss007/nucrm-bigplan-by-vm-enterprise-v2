/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID, uuidFromBytes } from '@/lib/uuid';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('randomUUID', () => {
  it('formats bytes as a v4 uuid', () => {
    expect(uuidFromBytes(new Uint8Array(16).fill(0))).toMatch(V4);
  });

  it('works in an insecure context (no crypto.randomUUID, e.g. plain http on an IP)', () => {
    const original = globalThis.crypto;
    try {
      // What a non-secure origin exposes: getRandomValues exists, randomUUID does not.
      Object.defineProperty(globalThis, 'crypto', {
        value: { getRandomValues: original.getRandomValues.bind(original) },
        configurable: true,
      });
      const a = randomUUID();
      const b = randomUUID();
      expect(a).toMatch(V4);
      expect(b).toMatch(V4);
      expect(a).not.toBe(b);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
  });
});
