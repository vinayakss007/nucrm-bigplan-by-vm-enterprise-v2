/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextResponse } from 'next/server';

/**
 * Tenant "2FA required" policy: the pure half (no DB, no Node APIs), so the
 * edge proxy can import it alongside lib/auth/two-factor-policy.ts on the server.
 *
 * The policy lives in tenants.settings.login_policy.two_factor
 * ({ enforcement: 'off' | 'optional' | 'required', grace_period_days,
 * required_since }) and was saved but never read at sign-in. A password
 * sign-in by a user without TOTP into a tenant whose grace period has run out
 * now gets a session token carrying `scope: TWO_FACTOR_ENROLLMENT_SCOPE`.
 * proxy.ts and requireAuth let that token reach only the paths listed here;
 * getCurrentUserForToken and the API gateway refuse it outright.
 */

/** JWT `scope` claim of a session that may only enroll TOTP. */
export const TWO_FACTOR_ENROLLMENT_SCOPE = 'two_factor_enrollment';

/** Error code of the 403 every other route answers to an enrollment session. */
export const TWO_FACTOR_ENROLLMENT_REQUIRED = 'TWO_FACTOR_ENROLLMENT_REQUIRED';

/** The only page an enrollment session can open; everything else redirects here. */
export const TWO_FACTOR_SETUP_PATH = '/auth/two-factor-setup';

/** An enrollment session is a one-sitting credential, never a remember-me one. */
export const TWO_FACTOR_ENROLLMENT_SESSION_DAYS = 1;

/**
 * Routes an enrollment session may call: start and confirm TOTP setup, sign
 * out, fetch a CSRF token. Disable and backup-code regeneration stay closed.
 */
const ENROLLMENT_API_PATHS = new Set([
  '/api/tenant/2fa/setup',
  '/api/tenant/2fa/verify',
  '/api/auth/2fa/setup',
  '/api/auth/2fa/verify',
  '/api/auth/logout',
  '/api/auth/csrf-token',
]);

export function isTwoFactorEnrollmentPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return ENROLLMENT_API_PATHS.has(path) || path === TWO_FACTOR_SETUP_PATH;
}

/**
 * The 403 for a scoped session outside its allowed paths, or null to proceed.
 * An unknown scope is restricted everywhere (fail closed).
 */
export function twoFactorEnrollmentGate(scope: string | undefined, pathname: string): NextResponse | null {
  if (scope === undefined) return null;
  if (scope === TWO_FACTOR_ENROLLMENT_SCOPE && isTwoFactorEnrollmentPath(pathname)) return null;
  return NextResponse.json(
    { ok: false, error: { code: TWO_FACTOR_ENROLLMENT_REQUIRED, message: 'Set up two-factor authentication to continue', details: { redirect: TWO_FACTOR_SETUP_PATH } } },
    { status: 403 },
  );
}

export interface TwoFactorPolicyInput {
  /** tenants.settings of the tenant the user signs into. */
  tenantSettings: unknown;
  totpEnabled: boolean | null | undefined;
  isSuperAdmin: boolean | null | undefined;
  now?: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * True when this sign-in must end in an enrollment-only session.
 *
 * - TOTP already enabled: no; the login TOTP step covers them.
 * - Super admin: no; platform accounts are outside any tenant policy and keep
 *   their existing sign-in (TOTP step only if they enabled it themselves).
 * - enforcement other than 'required': no.
 * - Grace period: the settings page promises existing users
 *   `grace_period_days` to set up 2FA. It runs from `required_since`, which
 *   the login-policy route stamps when enforcement becomes 'required'. A policy
 *   saved before that stamp existed has no start date, so the grace period is
 *   treated as over: enforcing a saved "required" is the fail-closed reading.
 */
export function requiresTwoFactorEnrollment(input: TwoFactorPolicyInput): boolean {
  if (input.totpEnabled === true || input.isSuperAdmin === true) return false;
  const settings = (input.tenantSettings ?? {}) as Record<string, unknown>;
  const policy = (settings['login_policy'] ?? {}) as Record<string, unknown>;
  const twoFactor = (policy['two_factor'] ?? {}) as Record<string, unknown>;
  if (twoFactor['enforcement'] !== 'required') return false;

  const grace = Number(twoFactor['grace_period_days'] ?? 0);
  const since = Date.parse(String(twoFactor['required_since'] ?? ''));
  if (!Number.isFinite(since) || !(grace > 0)) return true;
  const now = (input.now ?? new Date()).getTime();
  return now >= since + grace * DAY_MS;
}
