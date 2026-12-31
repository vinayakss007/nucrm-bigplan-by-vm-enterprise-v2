/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Per-request workspace liveness and 2FA-deadline checks for requireAuth
 * (audit 2026-12-30, findings 3 and 9). Pure: no DB, no Node APIs.
 *
 * Finding 3: requireAuth resolved the workspace from tenant_members only, so a
 * suspended, cancelled or soft-deleted workspace kept working for its sessions
 * and API keys, and an expired trial only locked pages (lib/tenant/context.ts
 * exempts every /api/ path).
 *
 * Finding 9: the "2FA required" policy (#5296) was evaluated only when a
 * session was minted, so full sessions issued during the grace period, and
 * API keys, kept working after the deadline.
 *
 * Rules, in order (super admins are outside tenant state and policy):
 *  1. suspended / cancelled / deleted_at set: 403 TENANT_INACTIVE on every path
 *     except account-level ones (/api/auth/*, client error and bug reports) and,
 *     for sessions, /api/tenant/me and /api/tenant/workspace so the user can
 *     see why and switch to another workspace. Keys get no exemption.
 *  2. trial lapsed (the page-lock rule, isTrialLapsed): 403 TRIAL_EXPIRED except
 *     the account-level paths and the /api/tenant families the pages that stay
 *     open for an expired trial need (billing and upgrade, export, account).
 *     Keys are refused on those families anyway (lib/auth/api-key-route-scope.ts).
 *  3. 2FA required, user without TOTP, grace period over: a full session is
 *     restricted to the enrollment paths exactly like an enrollment-scoped
 *     session (twoFactorEnrollmentGate); a key of such a user is refused.
 */
import { NextResponse } from 'next/server';
import {
  TWO_FACTOR_ENROLLMENT_REQUIRED, TWO_FACTOR_ENROLLMENT_SCOPE, TWO_FACTOR_SETUP_PATH,
  twoFactorEnrollmentGate, twoFactorPolicyStatus,
} from '@/lib/auth/two-factor-enrollment';

export const TENANT_INACTIVE = 'TENANT_INACTIVE';
export const TRIAL_EXPIRED = 'TRIAL_EXPIRED';

export interface TenantAccessState {
  status: string | null | undefined;
  deletedAt: Date | string | null | undefined;
  trialEndsAt: Date | string | null | undefined;
  /** tenants.settings -> login_policy -> two_factor (only that sub-object is read). */
  twoFactor: unknown;
  /** users.totp_enabled of the authenticated user (the key owner for keys). */
  totpEnabled: boolean | null | undefined;
}

const INACTIVE_STATUSES = new Set(['suspended', 'cancelled']);

/** Suspended, cancelled or soft-deleted. */
export function isTenantInactive(status: string | null | undefined, deletedAt: Date | string | null | undefined): boolean {
  return (deletedAt !== null && deletedAt !== undefined) || INACTIVE_STATUSES.has(String(status ?? ''));
}

/** The page-lock rule of lib/tenant/context.ts: `trial_expired`, or `trialing` past trial_ends_at. */
export function isTrialLapsed(status: string | null | undefined, trialEndsAt: Date | string | null | undefined, now: number = Date.now()): boolean {
  if (status === 'trial_expired') return true;
  return status === 'trialing' && !!trialEndsAt && new Date(trialEndsAt).getTime() < now;
}

/** Paths that are about the user, not the workspace: always reachable. */
const ACCOUNT_PREFIXES = ['/api/auth/', '/api/errors/client', '/api/bug-report'];

/** /api/tenant families an inactive workspace's session may still call. */
const INACTIVE_SESSION_FAMILIES = new Set(['me', 'workspace']);

/**
 * /api/tenant families an expired trial may still call: what the billing,
 * settings home and import-export pages (which the page lock leaves open) and
 * the app shell use.
 */
export const TRIAL_EXPIRED_FAMILIES: ReadonlySet<string> = new Set([
  'billing', 'plans', 'modules', 'subscriptions', 'usage-status', 'settings-status',
  'export', 'compliance', 'me', 'user', 'notifications', 'workspace', '2fa',
]);

function isAccountPath(pathname: string): boolean {
  return ACCOUNT_PREFIXES.some((p) => pathname === p.replace(/\/$/, '') || pathname.startsWith(p));
}

function tenantFamily(pathname: string): string | null {
  if (!pathname.startsWith('/api/tenant/')) return null;
  return pathname.slice('/api/tenant/'.length).split('/')[0] ?? '';
}

function denied(code: string, message: string): NextResponse {
  return NextResponse.json({ ok: false, error: { code, message } }, { status: 403 });
}

export interface TenantAccessOptions {
  authMethod: 'jwt' | 'api_key' | undefined;
  isSuperAdmin: boolean;
  now?: number;
}

/** The 403 for this request, or null to proceed. */
export function tenantAccessDenial(state: TenantAccessState, pathname: string, opts: TenantAccessOptions): NextResponse | null {
  if (opts.isSuperAdmin) return null;
  const isKey = opts.authMethod === 'api_key';
  const family = tenantFamily(pathname);

  if (isTenantInactive(state.status, state.deletedAt)) {
    if (!isKey && (isAccountPath(pathname) || (family !== null && INACTIVE_SESSION_FAMILIES.has(family)))) return null;
    return denied(TENANT_INACTIVE, 'This workspace is suspended or deleted');
  }

  if (isTrialLapsed(state.status, state.trialEndsAt, opts.now)) {
    const open = isAccountPath(pathname) || (family !== null && TRIAL_EXPIRED_FAMILIES.has(family));
    if (!open) return denied(TRIAL_EXPIRED, 'The free trial has ended. Upgrade to continue.');
  }

  const twoFactor = twoFactorPolicyStatus({
    tenantSettings: { login_policy: { two_factor: state.twoFactor ?? {} } },
    totpEnabled: state.totpEnabled,
    isSuperAdmin: false,
    now: opts.now === undefined ? undefined : new Date(opts.now),
  });
  if (twoFactor.enroll) {
    if (isKey) {
      return NextResponse.json(
        { ok: false, error: { code: TWO_FACTOR_ENROLLMENT_REQUIRED, message: 'The key owner must set up two-factor authentication', details: { redirect: TWO_FACTOR_SETUP_PATH } } },
        { status: 403 },
      );
    }
    return twoFactorEnrollmentGate(TWO_FACTOR_ENROLLMENT_SCOPE, pathname);
  }
  return null;
}
