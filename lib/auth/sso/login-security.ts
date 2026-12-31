/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * SSO sign-in runs the same checks as password sign-in (POST_login in
 * lib/auth/api-handlers.ts) once the IdP assertion is verified:
 *
 *   1. the tenant IP allow-list (checkLoginIpAllowed);
 *   2. the TOTP step for a user with TOTP enabled;
 *   3. the tenant "2FA required" policy: an enrollment-only session for a user
 *      without TOTP past the grace period (lib/auth/two-factor-enrollment.ts).
 *
 * Both callbacks used to mint a full 30-day session straight after the
 * assertion, so SSO bypassed all three.
 *
 * The TOTP step. Password login has no server-side challenge: it answers
 * `requires_2fa` and the client posts email + password + code again. SSO
 * cannot post the IdP assertion again, so the proven identity is carried
 * instead in a short-lived signed cookie (5 minutes, httpOnly). The login page
 * shows its existing code step, and POST /api/auth/sso/2fa checks the code with
 * the same verifyLoginSecondFactor and brute-force lockout as POST_login before
 * it issues the session. The challenge token has an audience and no `sub`, so
 * verifyToken never accepts it as a session, and a session token is never
 * accepted as a challenge.
 *
 * The tenant flag tenants.settings.login_policy.sso.idp_enforces_mfa (default
 * off) declares that the IdP already requires MFA. It then counts as the second
 * factor for SSO sign-ins: no TOTP step and no enrollment-only session. It does
 * not change password sign-in.
 */
import { randomUUID } from 'crypto';
import { SignJWT, jwtVerify } from 'jose';
import { eq } from 'drizzle-orm';
import type { NextResponse } from 'next/server';
import { sessions, ssoSessions, tenants, users } from '@/drizzle/schema';
import { withTenantContext } from '@/lib/db/rls';
import { checkLoginIpAllowed } from '@/lib/ip-whitelist';
import { loginRequiresTwoFactorEnrollment } from '@/lib/auth/two-factor-policy';
import { createToken, hashToken } from '@/lib/auth/session';
import { SsoLoginRefused } from '@/lib/auth/sso/login-policy';
import { safeRelativePath } from '@/lib/security/safe-relative-path';
import { TWO_FACTOR_ENROLLMENT_SCOPE, TWO_FACTOR_ENROLLMENT_SESSION_DAYS } from '@/lib/auth/two-factor-enrollment';

/** Lifetime of a full SSO session, as before. */
export const SSO_SESSION_DAYS = 30;

/** Cookie carrying the pending TOTP step of an SSO sign-in. */
export const SSO_TOTP_COOKIE = 'nucrm_sso_2fa';
export const SSO_TOTP_TTL_SECONDS = 5 * 60;
/** The login page shows its code step for this query. */
export const SSO_TOTP_LOGIN_PATH = '/auth/login?sso_2fa=1';
const SSO_TOTP_COOKIE_PATH = '/api/auth/sso';
const SSO_TOTP_AUDIENCE = 'nucrm:sso-totp-challenge';

/** Same wording as POST_login's ERR_IP_NOT_ALLOWED answer. */
export const SSO_IP_NOT_ALLOWED_MESSAGE = "Your IP address isn't on this workspace's allow list. Contact your administrator.";

/** Whether the tenant declared that its IdP enforces MFA (default false). */
export function idpEnforcesMfa(tenantSettings: unknown): boolean {
  if (!tenantSettings || typeof tenantSettings !== 'object') return false;
  const lp = (tenantSettings as { login_policy?: { sso?: { idp_enforces_mfa?: unknown } } }).login_policy;
  return lp?.sso?.idp_enforces_mfa === true;
}

export type SsoLoginStep =
  | { step: 'ip_denied' }
  | { step: 'totp' }
  | { step: 'session'; enroll: boolean };

/** The pure decision, in POST_login's order: IP, then TOTP, then the enrollment policy. */
export function decideSsoLoginStep(input: {
  ipAllowed: boolean;
  totpEnabled: boolean;
  idpEnforcesMfa: boolean;
  enrollRequired: boolean;
}): SsoLoginStep {
  if (!input.ipAllowed) return { step: 'ip_denied' };
  if (input.idpEnforcesMfa) return { step: 'session', enroll: false };
  if (input.totpEnabled) return { step: 'totp' };
  return { step: 'session', enroll: input.enrollRequired };
}

/**
 * The next step of an SSO sign-in whose assertion was verified for `userId`
 * in `tenantId`. A failed lookup throws: the caller must not fall back to a
 * full session.
 */
export async function resolveSsoLoginStep(args: { tenantId: string; userId: string; ip: string }): Promise<SsoLoginStep> {
  const gate = await checkLoginIpAllowed(args.tenantId, args.userId, args.ip);
  if (!gate.allowed) return decideSsoLoginStep({ ipAllowed: false, totpEnabled: false, idpEnforcesMfa: false, enrollRequired: false });

  const facts = await withTenantContext(args.tenantId, args.userId, async (tx) => {
    const [user] = await tx.select({ totpEnabled: users.totpEnabled, isSuperAdmin: users.isSuperAdmin })
      .from(users).where(eq(users.id, args.userId)).limit(1);
    const [tenant] = await tx.select({ settings: tenants.settings })
      .from(tenants).where(eq(tenants.id, args.tenantId)).limit(1);
    return { user, settings: tenant?.settings };
  });
  if (!facts.user) throw new Error('SSO user not found after sign-in');

  const totpEnabled = facts.user.totpEnabled === true;
  const waived = idpEnforcesMfa(facts.settings);
  // Only a user without TOTP can need enrollment; skip the lookup otherwise.
  const enrollRequired = !totpEnabled && !waived
    ? await loginRequiresTwoFactorEnrollment({ id: args.userId, totpEnabled: facts.user.totpEnabled, isSuperAdmin: facts.user.isSuperAdmin })
    : false;
  return decideSsoLoginStep({ ipAllowed: true, totpEnabled, idpEnforcesMfa: waived, enrollRequired });
}

/**
 * Write the session (and its sso_sessions audit row) for an SSO sign-in whose
 * checks have all passed. An enrollment session carries the restricted scope
 * and lasts one day, like password login.
 */
export async function issueSsoSession(args: {
  userId: string;
  tenantId: string;
  providerId: string;
  ip: string;
  userAgent?: string | null;
  enroll: boolean;
}): Promise<{ token: string; days: number }> {
  const days = args.enroll ? TWO_FACTOR_ENROLLMENT_SESSION_DAYS : SSO_SESSION_DAYS;
  const token = await createToken(args.userId, days, args.enroll ? TWO_FACTOR_ENROLLMENT_SCOPE : undefined);
  const tokenHash = await hashToken(token);
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

  // `sessions_user_own` validates the row with its USING clause and
  // `sso_sessions` has only `tenant_isolation`, so the block names both.
  await withTenantContext(args.tenantId, args.userId, async (tx) => {
    await tx.insert(sessions).values({
      userId: args.userId,
      tokenHash,
      expiresAt,
      ipAddress: args.ip,
      userAgent: args.userAgent?.slice(0, 255),
    });
    await tx.insert(ssoSessions).values({
      userId: args.userId,
      tenantId: args.tenantId,
      providerId: args.providerId,
      sessionId: tokenHash,
      idToken: null,
      samlAssertion: null,
      expiresAt,
    });
  });
  return { token, days };
}

/**
 * The legacy callback's outcome (lib/auth/sso.ts handleSSOCallback): a full or enrollment-only session, or (TOTP enabled) a pending code step:
 * no session yet, the challenge goes in the SSO_TOTP_COOKIE cookie.
 */
export type SSOCallbackResult =
  | { kind: 'session'; userId: string; sessionId: string; email: string; token: string; days: number; enroll: boolean }
  | { kind: 'totp'; userId: string; email: string; challenge: string };

/**
 * The end of the legacy callback (POST /api/auth/sso/[provider]) once the
 * account rules passed: the same checks, then its own session rows (a random
 * sso_sessions id, which the route returns, and the SAML assertion).
 */
export async function completeLegacySsoLogin(args: {
  userId: string;
  tenantId: string;
  providerId: string;
  email: string;
  ip?: string;
  idToken?: string;
  samlAssertion?: string;
}): Promise<SSOCallbackResult> {
  const { userId, tenantId, providerId, email } = args;
  const step = await resolveSsoLoginStep({ tenantId, userId, ip: args.ip ?? 'unknown' });
  if (step.step === 'ip_denied') throw new SsoLoginRefused(SSO_IP_NOT_ALLOWED_MESSAGE);
  if (step.step === 'totp') {
    const challenge = await signSsoTotpChallenge({ userId, tenantId, providerId, redirectTo: '/tenant' });
    return { kind: 'totp', userId, email, challenge };
  }

  const sessionId = randomUUID();
  const days = step.enroll ? TWO_FACTOR_ENROLLMENT_SESSION_DAYS : SSO_SESSION_DAYS;
  const token = await createToken(userId, days, step.enroll ? TWO_FACTOR_ENROLLMENT_SCOPE : undefined);
  const tokenHash = await hashToken(token);

  // sso_sessions is tenant-scoped and sessions is user-scoped; both need the
  // context on the connection that writes them.
  await withTenantContext(tenantId, userId, async (tx) => {
    const [session] = await tx.insert(ssoSessions).values({
      userId,
      tenantId,
      providerId,
      sessionId,
      idToken: args.idToken || null,
      samlAssertion: args.samlAssertion || null,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    }).returning();
    if (!session) throw new Error('Failed to create SSO session');

    await tx.insert(sessions).values({
      userId,
      tokenHash,
      expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
      ipAddress: args.ip,
    });
  });

  return { kind: 'session', userId, sessionId, email, token, days, enroll: step.enroll };
}

// ── The pending TOTP step ─────────────────────────────────────

export interface SsoTotpChallenge {
  userId: string;
  tenantId: string;
  providerId: string;
  /** Sanitised same-origin path to open after the code is accepted. */
  redirectTo: string;
}

function secret(): Uint8Array {
  const key = process.env['JWT_SECRET'];
  if (!key) throw new Error('JWT_SECRET is not configured; cannot sign the SSO 2FA challenge');
  return new TextEncoder().encode(key);
}

export async function signSsoTotpChallenge(c: SsoTotpChallenge): Promise<string> {
  // No `sub`: verifyToken refuses a token without one, so this is never a session.
  return new SignJWT({ uid: c.userId, tid: c.tenantId, pid: c.providerId, rt: c.redirectTo })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience(SSO_TOTP_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${SSO_TOTP_TTL_SECONDS}s`)
    .sign(secret());
}

/** The challenge in the cookie value, or null when missing, expired, forged or not a challenge. */
export async function readSsoTotpChallenge(token: string | undefined | null): Promise<SsoTotpChallenge | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), { audience: SSO_TOTP_AUDIENCE });
    const { uid, tid, pid, rt } = payload as Record<string, unknown>;
    if (typeof uid !== 'string' || !uid || typeof tid !== 'string' || !tid || typeof pid !== 'string' || !pid) return null;
    return { userId: uid, tenantId: tid, providerId: pid, redirectTo: safeRelativePath(typeof rt === 'string' ? rt : undefined, '/tenant') };
  } catch {
    return null;
  }
}

/** Put the challenge cookie on a response. */
export function setSsoTotpChallengeCookie(res: NextResponse, token: string, secure: boolean): void {
  res.cookies.set(SSO_TOTP_COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    maxAge: SSO_TOTP_TTL_SECONDS,
    // Only the step's own endpoint (POST /api/auth/sso/2fa) reads it.
    path: SSO_TOTP_COOKIE_PATH,
  });
}

export function clearSsoTotpChallengeCookie(res: NextResponse): void {
  res.cookies.set(SSO_TOTP_COOKIE, '', { httpOnly: true, sameSite: 'strict', maxAge: 0, path: SSO_TOTP_COOKIE_PATH });
}
