/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/** Length of one TOTP time step (RFC 6238 default). */
export const TOTP_STEP_SECONDS = 30;

/**
 * Verify a 6-digit TOTP code against a base32 secret.
 * @param secret - The base32 encoded TOTP secret.
 * @param token - The 6-digit code to verify.
 * @param window - Number of adjacent 30s time steps to accept on each side.
 * @returns boolean - True if the code is valid.
 */
export function verifyTOTP(secret: string, token: string, window = 1): boolean {
  return matchTOTPStep(secret, token, window) !== null;
}

/**
 * Like verifyTOTP, but returns the time step (unix seconds / 30) the code
 * matched, or null. Sign-in uses the step to refuse a replayed code: a code
 * stays valid for up to ~90 s (±1 step), so verifyTOTP alone lets an observed
 * code be used again inside that window (see lib/auth/totp-login.ts).
 */
export function matchTOTPStep(secret: string, token: string, window = 1): number | null {
  if (!secret || !token) return null;
  if (!/^\d{6}$/.test(token)) return null;

  const b32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0;
  const kb: number[] = [];

  for (const c of secret.replace(/[^A-Za-z0-7]/g, '').toUpperCase()) {
    const idx = b32.indexOf(c);
    if (idx === -1) continue;
    val = (val << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      kb.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  if (kb.length === 0) return null;
  const key = Buffer.from(kb);
  const counter = Math.floor(Date.now() / (TOTP_STEP_SECONDS * 1000));

  // Check current and adjacent time windows
  for (let i = -window; i <= window; i++) {
    const buf = Buffer.alloc(8);
    // writeBigInt64BE expects a BigInt. BigInt(counter + i) is correct.
    buf.writeBigInt64BE(BigInt(counter + i));

    const hmac = createHmac('sha1', key);
    hmac.update(buf);
    const digest = hmac.digest();

    const offset = digest[digest.length - 1]! & 0xf;
    const code = ((digest[offset]! & 0x7f) << 24 |
                  (digest[offset + 1]! & 0xff) << 16 |
                  (digest[offset + 2]! & 0xff) << 8 |
                  (digest[offset + 3]! & 0xff)) % 1000000;

    // Constant-time comparison of the derived code against the submitted token.
    // Both are exactly 6 ASCII digits (token is validated by /^\d{6}$/ above and
    // the derived code is left-padded to 6), so the buffers are equal length and
    // timingSafeEqual is safe. Avoids the timing leak of a short-circuiting `===`.
    const codeBuf = Buffer.from(code.toString().padStart(6, '0'), 'utf8');
    const tokenBuf = Buffer.from(token, 'utf8');
    if (codeBuf.length === tokenBuf.length && timingSafeEqual(codeBuf, tokenBuf)) {
      return counter + i;
    }
  }

  return null;
}

/**
 * Generate a random 20-byte TOTP secret, base32-encoded.
 * Consolidated here so all 2FA routes share one implementation (Issue #1263).
 */
export function generateTOTPSecret(): string {
  const bytes = randomBytes(20);
  const b32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let result = '';
  let bits = 0, value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += b32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) result += b32[(value << (5 - bits)) & 31];
  return result;
}
