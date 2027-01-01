/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Anonymous public tickets are filed unverified and confirmed by email
 * (finder3 #12).
 *
 * `POST /api/public/tickets` without a portal session used to look the email up
 * among the workspace's contacts, answer 404 "No account found" or 201, and file
 * the ticket under that contact. Anyone with a workspace id could learn who its
 * customers are and file tickets in their name.
 *
 * Now the anonymous path never reads `contacts`. It files the ticket with no
 * contact, marks it unverified in `metadata.public_submission`, and mails a
 * confirmation link to the address given. The response is the same whatever the
 * address is. Only when the link's holder confirms (proving they read that
 * mailbox) is the ticket attached to the matching contact and given the priority
 * that was asked for.
 *
 * The link carries `<tenantId>.<ticketId>.<secret>`; only the SHA-256 of the
 * secret is stored, and it expires after CONFIRM_TTL_HOURS.
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto';

export const PUBLIC_SUBMISSION_KEY = 'public_submission';
export const CONFIRM_TTL_HOURS = 72;

const PRIORITY_RANK = { low: 0, medium: 1, high: 2, urgent: 3 } as const;
export type TicketPriority = keyof typeof PRIORITY_RANK;

/** Unverified tickets are filed at no more than `medium`; the asked-for priority applies on confirmation. */
export function unverifiedPriority(requested: TicketPriority): TicketPriority {
  return PRIORITY_RANK[requested] > PRIORITY_RANK.medium ? 'medium' : requested;
}

export interface PublicSubmissionMeta {
  email: string;
  verified: boolean;
  requested_priority: TicketPriority;
  token_hash?: string;
  expires_at?: string;
  verified_at?: string;
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/** A new confirmation secret and the metadata to store with the unverified ticket. */
export function newSubmission(email: string, requested: TicketPriority, now = new Date()): { secret: string; meta: PublicSubmissionMeta } {
  const secret = randomBytes(32).toString('base64url');
  return {
    secret,
    meta: {
      email: email.trim().toLowerCase(),
      verified: false,
      requested_priority: requested,
      token_hash: hashSecret(secret),
      expires_at: new Date(now.getTime() + CONFIRM_TTL_HOURS * 3600_000).toISOString(),
    },
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export function buildConfirmToken(tenantId: string, ticketId: string, secret: string): string {
  return `${tenantId}.${ticketId}.${secret}`;
}

export function parseConfirmToken(token: unknown): { tenantId: string; ticketId: string; secret: string } | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const [tenantId, ticketId, secret, extra] = token.split('.');
  if (extra !== undefined || !tenantId || !ticketId || !secret) return null;
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(ticketId) || !SECRET_RE.test(secret)) return null;
  return { tenantId, ticketId, secret };
}

/** Whether `secret` confirms the stored submission (unverified, unexpired, hash matches). */
export function secretMatches(meta: unknown, secret: string, now = new Date()): meta is PublicSubmissionMeta {
  if (!meta || typeof meta !== 'object') return false;
  const m = meta as Partial<PublicSubmissionMeta>;
  if (m.verified !== false || typeof m.token_hash !== 'string' || typeof m.expires_at !== 'string') return false;
  if (!(Date.parse(m.expires_at) > now.getTime())) return false;
  const a = Buffer.from(m.token_hash, 'hex');
  const b = Buffer.from(hashSecret(secret), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function confirmUrl(token: string): string {
  const appUrl = process.env['NEXT_PUBLIC_APP_URL']?.replace(/\/$/, '') ?? '';
  return `${appUrl}/portal/confirm-ticket?token=${encodeURIComponent(token)}`;
}
