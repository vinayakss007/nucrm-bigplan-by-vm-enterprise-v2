/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Self-service email change (PATCH /api/user/profile, then
 * POST /api/user/profile/confirm-email).
 *
 * The PATCH used to switch users.email at once, with no current password and
 * no proof the caller owns the new address: anyone holding a session (a
 * stolen cookie, an unlocked laptop) could move the account to their own
 * address and then reset the password. Now:
 *
 *   1. the caller proves it is the account holder again: the current password,
 *      or, for an SSO-only account (no password), a session that an SSO sign-in
 *      created in the last SSO_REAUTH_WINDOW_MINUTES;
 *   2. the change is only recorded as pending in users.metadata.pending_email_change
 *      (the hash of a random token, the new address, an expiry; no migration);
 *   3. a confirmation link goes to the NEW address and a notice to the OLD one;
 *   4. the address switches only when the signed-in user posts the token from
 *      that link, and then every other session of the user is revoked.
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { escapeHtml } from '@/lib/email/escape-html';
import { devLogger } from '@/lib/dev-logger';

export const EMAIL_CHANGE_TTL_HOURS = 24;
/** An SSO-only account may change its email only this soon after an SSO sign-in. */
export const SSO_REAUTH_WINDOW_MINUTES = 10;
/** The page the confirmation link opens (signed in; it posts the token). */
export const EMAIL_CHANGE_CONFIRM_PATH = '/tenant/settings/profile/confirm-email';
/** Key under users.metadata. */
export const PENDING_EMAIL_CHANGE_KEY = 'pending_email_change';

export interface PendingEmailChange {
  email: string;
  token_hash: string;
  expires_at: string;
  requested_at: string;
}

export function hashEmailChangeToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A fresh token and the pending record that stores only its hash. */
export function newPendingEmailChange(email: string, now = new Date()): { token: string; pending: PendingEmailChange } {
  const token = randomBytes(32).toString('hex');
  return {
    token,
    pending: {
      email,
      token_hash: hashEmailChangeToken(token),
      expires_at: new Date(now.getTime() + EMAIL_CHANGE_TTL_HOURS * 60 * 60 * 1000).toISOString(),
      requested_at: now.toISOString(),
    },
  };
}

/** The pending change in users.metadata, or null when absent or malformed. */
export function readPendingEmailChange(metadata: unknown): PendingEmailChange | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const raw = (metadata as Record<string, unknown>)[PENDING_EMAIL_CHANGE_KEY];
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p['email'] !== 'string' || typeof p['token_hash'] !== 'string' || typeof p['expires_at'] !== 'string') return null;
  return {
    email: p['email'],
    token_hash: p['token_hash'],
    expires_at: p['expires_at'],
    requested_at: typeof p['requested_at'] === 'string' ? p['requested_at'] : '',
  };
}

/** Whether `token` redeems `pending` now (constant-time hash compare, unexpired). */
export function pendingEmailChangeAccepts(pending: PendingEmailChange | null, token: string, now = new Date()): boolean {
  if (!pending) return false;
  const expires = Date.parse(pending.expires_at);
  if (!Number.isFinite(expires) || expires <= now.getTime()) return false;
  const a = Buffer.from(hashEmailChangeToken(token), 'hex');
  const b = Buffer.from(pending.token_hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Re-authentication of an SSO-only account: this very session was issued by
 * an SSO sign-in (its token hash has an sso_sessions row) less than
 * SSO_REAUTH_WINDOW_MINUTES ago. The user re-proves identity by signing in
 * with the IdP again. Anything else, including a password-less account that
 * never used SSO, is refused.
 */
export function isRecentSsoSession(args: { sessionCreatedAt: Date | null; fromSso: boolean; now?: Date }): boolean {
  if (!args.fromSso || !args.sessionCreatedAt) return false;
  const age = (args.now ?? new Date()).getTime() - args.sessionCreatedAt.getTime();
  return age >= 0 && age <= SSO_REAUTH_WINDOW_MINUTES * 60 * 1000;
}

/**
 * Mail the confirmation link to the new address and a notice to the old one.
 * Returns whether the confirmation mail was accepted. sendEmail resolves
 * {success:false} rather than throwing (#3045); a throw is logged too.
 */
export async function sendEmailChangeMails(args: {
  oldEmail: string;
  newEmail: string;
  fullName: string | null;
  confirmUrl: string;
}): Promise<{ confirmSent: boolean }> {
  const name = escapeHtml(String(args.fullName || 'there'));
  const confirmUrl = escapeHtml(args.confirmUrl);
  let confirmSent = false;
  try {
    const confirm = await sendEmail({
      to: args.newEmail,
      subject: 'Confirm your new email address — NuCRM',
      html: renderEmailLayout({
        title: 'Confirm your new email address',
        bodyHtml: `
          <p>Hi ${name},</p>
          <p>Someone signed in to your NuCRM account asked to change its email address to this one. Confirm the change while signed in:</p>
          <p style="text-align: center; margin: 30px 0;">
            <a href="${confirmUrl}" style="background-color: #7c3aed; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">Confirm email change</a>
          </p>
          <p style="color: #666; font-size: 14px;">The link expires in ${EMAIL_CHANGE_TTL_HOURS} hours. If you did not ask for this, ignore this email and nothing changes.</p>
          <p style="color: #999; font-size: 12px;">If the button doesn't work, open this URL:<br>${confirmUrl}</p>`,
      }),
      text: `Hi ${args.fullName || 'there'},\n\nConfirm the change of your NuCRM email address to this one while signed in:\n\n${args.confirmUrl}\n\nThe link expires in ${EMAIL_CHANGE_TTL_HOURS} hours. If you did not ask for this, ignore this email.`,
    });
    confirmSent = confirm.success;
    if (!confirm.success) devLogger.error(new Error(`[email-change] confirmation email rejected: ${confirm.error ?? 'unknown'}`), '[email-change]');
  } catch (e) {
    devLogger.error(e as Error, '[email-change] confirmation email failed');
  }

  try {
    const notice = await sendEmail({
      to: args.oldEmail,
      subject: 'Your NuCRM email address is being changed',
      html: renderEmailLayout({
        title: 'Email change requested',
        bodyHtml: `
          <p>Hi ${name},</p>
          <p>Someone signed in to your NuCRM account asked to change its email address to <strong>${escapeHtml(args.newEmail)}</strong>.</p>
          <p>The address changes only after the link sent to the new address is confirmed. If this wasn't you, change your password now and sign out your other sessions.</p>`,
      }),
      text: `Hi ${args.fullName || 'there'},\n\nSomeone signed in to your NuCRM account asked to change its email address to ${args.newEmail}. It changes only after the link sent there is confirmed. If this wasn't you, change your password now.`,
    });
    if (!notice.success) devLogger.error(new Error(`[email-change] notice email rejected: ${notice.error ?? 'unknown'}`), '[email-change]');
  } catch (e) {
    devLogger.error(e as Error, '[email-change] notice email failed');
  }
  return { confirmSent };
}
