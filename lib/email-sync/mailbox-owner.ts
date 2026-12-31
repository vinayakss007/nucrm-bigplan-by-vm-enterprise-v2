/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Pure mailbox-ownership rules (finder4 #5); see `access.ts` for the read
 * scope. Kept free of database imports because the OAuth callback path
 * (`service.ts`) reaches it from an unauthenticated surface, which the
 * portal RLS-context guard walks.
 */
import type { AuthContext } from '@/lib/auth/middleware';

type Who = Pick<AuthContext, 'userId' | 'isAdmin' | 'isSuperAdmin'>;

/** The member recorded as having connected the mailbox, or null for legacy rows. */
export function mailboxOwnerId(config: unknown): string | null {
  const connectedBy = (config as { connectedBy?: unknown } | null | undefined)?.connectedBy;
  return typeof connectedBy === 'string' && connectedBy ? connectedBy : null;
}

/** Admins see and manage every mailbox. */
export function isWorkspaceAdmin(who: Who): boolean {
  return who.isAdmin === true || who.isSuperAdmin === true;
}

/**
 * May `who` replace or disconnect this mailbox? True when there is no active
 * mailbox, when `who` is an admin, or when `who` connected it.
 */
export function canManageMailbox(
  who: Who,
  mailbox: { config: unknown; isActive?: boolean | null } | null | undefined,
): boolean {
  if (!mailbox || mailbox.isActive === false) return true;
  if (isWorkspaceAdmin(who)) return true;
  const owner = mailboxOwnerId(mailbox.config);
  return owner !== null && owner === who.userId;
}

export const MAILBOX_OWNED_BY_OTHER =
  'This mailbox was connected by another member. Only that member or a workspace admin can replace or disconnect it.';
