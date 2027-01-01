/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #7 — SSO must not adopt a pre-existing password account whose email
 * was never verified.
 *
 * Signup creates a password user with `emailVerified = false`, and an email change
 * on the profile resets it to false. Whoever registered (or renamed an account to)
 * `newhire@victimcorp.com` first held such an account; when the real employee then
 * signed in through Victimcorp's IdP, the callback set `emailVerified: true`, added
 * the membership, and the squatter kept logging in with their own password.
 *
 * The IdP proves who the person signing in is, not who created the local row, so
 * an unverified password account is refused. The mailbox owner recovers it with
 * "Forgot password" (the reset link goes to the mailbox and revokes the other
 * sessions), signs in, verifies the email, and can then use SSO.
 */
export const UNVERIFIED_PASSWORD_ACCOUNT_MESSAGE =
  'An account with this email already exists but its email address was never verified. ' +
  'Sign in to it with its password (use Forgot password if needed) and verify the email, then use SSO.';

export function isUnverifiedPasswordAccount(user: {
  passwordHash?: string | null;
  emailVerified?: boolean | null;
}): boolean {
  return !!user.passwordHash && user.emailVerified !== true;
}

/** Thrown by the legacy SSO path; the route answers 403 with the message. */
export class SsoAccountLinkRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsoAccountLinkRefused';
  }
}
