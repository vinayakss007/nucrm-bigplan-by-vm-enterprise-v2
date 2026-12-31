/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Signer tokens for the built-in e-signature flow (#1613, migration 0168).
 *
 * The raw token is the credential for /p/sign/[token]. It exists only in memory
 * and in the emailed link; `signing_requests.signers[*].tokenHash` stores its
 * SHA-256 hex digest (the lib/auth/token-hash.ts convention), so a read of the
 * table or a backup cannot be used to sign.
 */
import { randomBytes } from 'crypto';
import { hashTokenCredential } from '@/lib/auth/token-hash';

/** Generate an unguessable per-signer signing token (32 random bytes, base64url). */
export function generateSignerToken(): string {
  return randomBytes(32).toString('base64url');
}

/** The stored form of a signer token: its SHA-256 hex digest. */
export function hashSignerToken(token: string): string {
  return hashTokenCredential(token);
}

/** A raw signer token paired with its signer. In memory only, for the email. */
export interface SignerTokenGrant {
  email: string;
  name: string;
  token: string;
}
