/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Which account, if any, a tenant SSO assertion may sign in (finder3 #1).
 *
 * A tenant's IdP speaks for the tenant, not for the platform: users are global
 * rows matched by email, so without these rules an admin's IdP could sign in
 * any user (a super admin included) and the session then reached that user's
 * other workspaces.
 *
 *  - Super admins never sign in through tenant SSO.
 *  - An IdP that says `email_verified: false` is refused.
 *  - Unverified domain: only an existing, active member of the provider's tenant
 *    who belongs to no other workspace. No account is created or linked.
 *  - Verified domain: the domain owner controls the mailbox, so a new user may be
 *    created and an existing non-member linked. A member an admin removed is
 *    still refused (re-invite is the admin's call).
 */
export type SsoMemberStatus = 'active' | 'invited' | 'pending' | 'suspended' | 'removed' | string;

export interface SsoLoginFacts {
  /** Domain of the asserted email is DNS-verified on this provider. */
  domainVerified: boolean;
  /** The IdP's `email_verified` claim, if it sent one. */
  emailVerifiedClaim?: boolean | undefined;
  /** The global user with this email, or null. */
  user: { isSuperAdmin: boolean | null; deletedAt: Date | null } | null;
  /** That user's membership row in the provider's tenant, or null. */
  membershipStatus: SsoMemberStatus | null;
  /** Active memberships of that user in OTHER tenants. */
  otherActiveMemberships: number;
}

export type SsoLoginDecision =
  | { allow: true; action: 'create' | 'link' | 'member' | 'reactivate' }
  | { allow: false; reason: string };

export const SSO_DENY = {
  superAdmin: 'Platform administrators cannot sign in through workspace SSO. Use your password.',
  emailUnverified: 'Your identity provider has not verified this email address',
  inactive: 'This account is no longer active',
  removed: 'Your access to this workspace was removed. Ask an admin to invite you again.',
  notMember:
    'SSO for this domain is not verified yet, so it can only sign in existing members of this workspace. Ask your admin to verify the domain.',
  otherWorkspaces:
    'SSO for this domain is not verified yet, and this account belongs to other workspaces. Sign in with your password, or ask your admin to verify the domain.',
} as const;

export function decideSsoLogin(f: SsoLoginFacts): SsoLoginDecision {
  if (f.emailVerifiedClaim === false) return { allow: false, reason: SSO_DENY.emailUnverified };

  if (!f.user) {
    return f.domainVerified
      ? { allow: true, action: 'create' }
      : { allow: false, reason: SSO_DENY.notMember };
  }
  if (f.user.deletedAt) return { allow: false, reason: SSO_DENY.inactive };
  if (f.user.isSuperAdmin) return { allow: false, reason: SSO_DENY.superAdmin };
  if (f.membershipStatus === 'removed') return { allow: false, reason: SSO_DENY.removed };

  if (f.domainVerified) {
    if (f.membershipStatus === 'active') return { allow: true, action: 'member' };
    if (f.membershipStatus) return { allow: true, action: 'reactivate' };
    return { allow: true, action: 'link' };
  }

  // Unverified domain: existing active members confined to this workspace only.
  if (f.membershipStatus !== 'active') return { allow: false, reason: SSO_DENY.notMember };
  if (f.otherActiveMemberships > 0) return { allow: false, reason: SSO_DENY.otherWorkspaces };
  return { allow: true, action: 'member' };
}

/** Thrown inside the provisioning transaction so nothing is written on a refusal. */
export class SsoLoginRefused extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'SsoLoginRefused';
  }
}
