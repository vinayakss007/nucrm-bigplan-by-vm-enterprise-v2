/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/auth/sso/callback?code=...&state=...
 *
 * IdP redirects the browser here after the user authenticates. We verify
 * the state cookie, exchange the auth code for an ID token, verify the
 * token signature against the IdP's JWKS, upsert the user, attach them
 * to the provider's tenant, and create a session cookie.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withSecurityContext } from '@/lib/db/rls';
import { withSsoProviderLookupContext } from '@/lib/db/sso-lookup-context';
import {
  ssoProviders,
  users,
  tenantMembers,
  roles,
} from '@/drizzle/schema';
import { eq, sql } from 'drizzle-orm';
import { transitionStatus } from '@/lib/state/transition';
import { ConcurrencyError } from '@/lib/concurrency';
import { exchangeAndVerify, loadProviderConfig } from '@/lib/auth/sso/oidc';
import { readSsoState, clearSsoState, sanitizeRedirectTo } from '@/lib/auth/sso/state';
import { setSessionCookie } from '@/lib/auth/session';
import { cookieSecureForRequest } from '@/lib/auth/cookie-security';
import { getClientIp } from '@/lib/client-ip';
import { logger } from '@/lib/logger';
import { TWO_FACTOR_SETUP_PATH } from '@/lib/auth/two-factor-enrollment';
import {
  issueSsoSession, resolveSsoLoginStep, setSsoTotpChallengeCookie, signSsoTotpChallenge,
  SSO_IP_NOT_ALLOWED_MESSAGE, SSO_TOTP_LOGIN_PATH,
} from '@/lib/auth/sso/login-security';
import { selectLeastPrivilegeRole } from '@/lib/auth/default-role';
import { decrypt } from '@/lib/crypto';
import { isDomainVerified } from '@/lib/auth/sso/domain-verification';
import { decideSsoLogin, SsoLoginRefused } from '@/lib/auth/sso/login-policy';
import { readSsoMembershipFacts } from '@/lib/auth/sso/membership-facts';
import { isUnverifiedPasswordAccount, UNVERIFIED_PASSWORD_ACCOUNT_MESSAGE } from '@/lib/auth/sso/account-link';
import { logError } from '@/lib/errors-server';

export function redactRequestUrl(requestUrl: string): string {
  try {
    return new URL(requestUrl).pathname;
  } catch {
    return '(invalid-url)';
  }
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const stateParam = url.searchParams.get('state');
  const errorParam = url.searchParams.get('error');

  // IdP can short-circuit with ?error=access_denied etc.
  if (errorParam) {
    await clearSsoState();
    return redirectToLogin(`SSO failed: ${errorParam}`);
  }
  if (!code || !stateParam) {
    await clearSsoState();
    return redirectToLogin('SSO callback missing code/state');
  }

  const stateCookie = await readSsoState();
  if (!stateCookie) {
    return redirectToLogin('SSO state expired or missing — try again');
  }
  if (stateCookie.state !== stateParam) {
    await clearSsoState();
    return redirectToLogin('SSO state mismatch');
  }

  // 0140's primary-key arm: the state cookie names the provider, and nothing is
  // authenticated yet, so `sso_providers.tenant_isolation` alone would match zero
  // rows and bounce a successfully authenticated user as "no longer available".
  const [provider] = await withSsoProviderLookupContext(stateCookie.providerId, (tx) => tx
    .select({
      id: ssoProviders.id,
      tenantId: ssoProviders.tenantId,
      config: ssoProviders.config,
      isActive: ssoProviders.isActive,
    })
    .from(ssoProviders)
    .where(eq(ssoProviders.id, stateCookie.providerId))
    .limit(1));
  if (!provider || !provider.isActive) {
    await clearSsoState();
    return redirectToLogin('SSO provider is no longer available');
  }

  let cfg;
  try {
    cfg = loadProviderConfig(provider.config, decrypt);
  } catch (err) {
    void logError({ error: err, context: 'auth/sso/callback decrypt provider config', requestUrl: redactRequestUrl(request.url), requestMethod: request.method });
    await clearSsoState();
    return redirectToLogin('SSO provider configuration is invalid');
  }
  const redirectUri = absoluteCallbackUrl(request);

  // Token exchange + ID token verification. exchangeAndVerify checks
  // issuer, audience, signature, expiry, and nonce.
  let claims;
  try {
    claims = await exchangeAndVerify({
      provider: cfg,
      code,
      redirectUri,
      expectedNonce: stateCookie.nonce,
    });
  } catch (err) {
    void logError({ error: err, context: 'auth/sso/callback token exchange/verify', requestUrl: redactRequestUrl(request.url), requestMethod: request.method });
    await clearSsoState();
    return redirectToLogin('Could not verify your SSO login');
  }

  const email = (claims.email || '').toLowerCase().trim();
  if (!email) {
    await clearSsoState();
    return redirectToLogin('Identity provider did not return an email');
  }
  // Belt-and-braces: the IdP may issue tokens for any user in their tenancy,
  // but only domains explicitly claimed in config get to log in.
  const allowedDomains = Array.isArray(cfg.email_domains) ? cfg.email_domains : [];
  if (!allowedDomains.map((d) => d.toLowerCase()).includes(email.split('@')[1] || '')) {
    await clearSsoState();
    return redirectToLogin('Your email domain is not authorised for this workspace');
  }

  // finder3 #1: the IdP speaks for this tenant only. Which account it may sign in
  // depends on whether the domain is DNS-verified (lib/auth/sso/login-policy.ts).
  const emailDomain = email.split('@')[1] || '';
  let userId: string;
  try {
    userId = await upsertUserAndMembership({
      email,
      fullName: claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(' ') || null,
      tenantId: provider.tenantId,
      providerId: provider.id,
      domainVerified: isDomainVerified(provider.config, emailDomain),
      emailVerifiedClaim: emailVerifiedClaim(claims.email_verified),
    });
  } catch (err) {
    if (err instanceof SsoLoginRefused) {
      await clearSsoState();
      return redirectToLogin(err.reason);
    }
    throw err;
  }

  // Password sign-in parity (lib/auth/sso/login-security.ts): the tenant IP
  // allow-list, the TOTP step and the "2FA required" policy run before any
  // session exists. The trusted client IP, as POST_login reads it.
  const ip = getClientIp(request);
  const step = await resolveSsoLoginStep({ tenantId: provider.tenantId, userId, ip });
  await clearSsoState();
  // #1213 (CWE-601): only same-origin relative paths — protocol-relative
  // URLs ("//evil.com") must not become the redirect target.
  const dest = sanitizeRedirectTo(stateCookie.redirectTo, '/tenant');

  if (step.step === 'ip_denied') {
    logger.warn('SSO login denied by IP allow list', { userId, ip, tenantId: provider.tenantId });
    return redirectToLogin(SSO_IP_NOT_ALLOWED_MESSAGE);
  }
  if (step.step === 'totp') {
    // No session yet: the login page asks for the code (POST /api/auth/sso/2fa).
    const challenge = await signSsoTotpChallenge({ userId, tenantId: provider.tenantId, providerId: provider.id, redirectTo: dest });
    const res = NextResponse.redirect(new URL(SSO_TOTP_LOGIN_PATH, request.url), 302);
    setSsoTotpChallengeCookie(res, challenge, cookieSecureForRequest(request));
    return res;
  }

  // Mint our normal session cookie (same flow as password login), plus
  // record an sso_sessions row so admins can audit / revoke.
  const session = await issueSsoSession({
    userId,
    tenantId: provider.tenantId,
    providerId: provider.id,
    ip,
    userAgent: request.headers.get('user-agent'),
    enroll: step.enroll,
  });
  await setSessionCookie(session.token, session.days);

  // Tenant policy "2FA required" + no TOTP yet: the session only reaches the setup page.
  if (step.enroll) return NextResponse.redirect(new URL(TWO_FACTOR_SETUP_PATH, request.url), 302);
  return NextResponse.redirect(new URL(dest, request.url), 302);
}

/**
 * Find-or-create the user, set lastTenantId so they land in the SSO tenant,
 * and ensure a tenant_members row exists with a sane default role.
 */
async function upsertUserAndMembership(args: {
  email: string;
  fullName: string | null;
  tenantId: string;
  providerId: string;
  domainVerified: boolean;
  emailVerifiedClaim: boolean | undefined;
}): Promise<string> {
  // The user upsert and the tenant-membership upsert must succeed or fail
  // together: a created/updated user with no membership row (or vice versa)
  // leaves the account in an inconsistent, un-loginable state.
  // Pre-auth provisioning runs under the security context (same as signup):
  // a bare connection cannot satisfy the fail-closed `users` policies and
  // every first-time SSO login would 500.
  return withSecurityContext(async (tx) => {
    // 1. user — matched case-insensitively: emails are stored as typed.
    const [existingUser] = await tx
      .select({
        id: users.id,
        isSuperAdmin: users.isSuperAdmin,
        deletedAt: users.deletedAt,
        passwordHash: users.passwordHash,
        emailVerified: users.emailVerified,
      })
      .from(users)
      .where(sql`lower(${users.email}) = ${args.email}`)
      .limit(1);

    const facts = existingUser
      ? await readSsoMembershipFacts(tx, existingUser.id, args.tenantId)
      : { member: null, otherActiveMemberships: 0 };
    const membership = facts.member;

    // Decide before any write, so a refusal leaves the account untouched.
    const decision = decideSsoLogin({
      domainVerified: args.domainVerified,
      emailVerifiedClaim: args.emailVerifiedClaim,
      user: existingUser
        ? { isSuperAdmin: existingUser.isSuperAdmin, deletedAt: existingUser.deletedAt }
        : null,
      membershipStatus: membership?.status ?? null,
      otherActiveMemberships: facts.otherActiveMemberships,
    });
    if (!decision.allow) throw new SsoLoginRefused(decision.reason);

    // finder3 #7: whoever registered this address first may not be the person the
    // IdP just authenticated. Refuse before any write, so the squatter's account is
    // neither marked verified nor given a membership in this tenant.
    if (existingUser && isUnverifiedPasswordAccount(existingUser)) {
      throw new SsoLoginRefused(UNVERIFIED_PASSWORD_ACCOUNT_MESSAGE);
    }

    let userId: string;
    if (existingUser) {
      userId = existingUser.id;
      await tx
        .update(users)
        .set({
          emailVerified: true,
          lastTenantId: args.tenantId,
          updatedAt: new Date(),
          ...(args.fullName ? { fullName: args.fullName } : {}),
        })
        .where(eq(users.id, userId));
    } else {
      const [created] = await tx
        .insert(users)
        .values({
          email: args.email,
          fullName: args.fullName ?? args.email,
          emailVerified: true,
          lastTenantId: args.tenantId,
        })
        .returning({ id: users.id });
      if (!created) throw new Error('Failed to create user');
      userId = created.id;
    }

    // 2. membership — pick a least-privilege default role for the tenant
    const existingMember = membership;

    if (!existingMember) {
      // SECURITY: pick a LEAST-PRIVILEGE default role for auto-provisioned SSO
      // users. The previous code fell back to `admin` when `sales_rep` was
      // missing, so any tenant that renamed/removed the sales_rep role would make
      // every SSO login a tenant admin (privilege escalation). See
      // selectLeastPrivilegeRole below.
      const tenantRoles = await tx
        .select({ id: roles.id, slug: roles.slug, sortOrder: roles.sortOrder })
        .from(roles)
        .where(eq(roles.tenantId, args.tenantId));

      const chosen = selectLeastPrivilegeRole(tenantRoles);

      if (chosen) {
        await tx.insert(tenantMembers).values({
          tenantId: args.tenantId,
          userId,
          roleId: chosen.id,
          roleSlug: chosen.slug,
          status: 'active',
          joinedAt: new Date(),
        });
      } else {
        // Only an admin role exists — do NOT auto-grant admin via SSO. Refuse the
        // whole login (rolling back a just-created user): a session without a
        // membership here would land the user in some other workspace.
        void logError({
          error: new Error(`[sso/callback] no non-admin role in tenant ${args.tenantId}; refusing to auto-provision ${userId} as admin`),
          context: 'auth/sso/callback no non-admin role',
          level: 'warning',
        });
        throw new SsoLoginRefused('This workspace has no role to give new SSO users. Ask an admin to invite you.');
      }
    } else if (existingMember.status !== 'active' && existingMember.status !== 'removed') {
      // Reactivate members whose access simply lapsed (e.g. 'invited'/'pending'/
      // 'suspended'), but NOT members an admin explicitly removed — SSO must not
      // silently undo a deliberate removal. A removed member has to be re-invited
      // by an admin. Active members are left untouched.
      // #3407: the read above is unlocked — carry the from-set into the write
      // so an admin who removes this member in the gap wins. SSO must never
      // silently undo a deliberate removal by reactivating on an id-only write.
      // #3407 PR-4A: the claim goes through the shared helper, which adds the
      // tenant + tombstone gate. The from-set stays SSO-specific: only lapsed
      // access is revived here — a deliberately removed member is never
      // silently reactivated by an IdP login (that is the registry's job for
      // SCIM's inactive state, a different rule).
      const reactivated = await transitionStatus(tx, {
        table: tenantMembers,
        id: existingMember.id,
        tenantId: args.tenantId,
        from: ['invited', 'pending', 'suspended'],
        to: 'active',
        patch: { updatedAt: new Date() },
      });
      if (!reactivated.ok) throw new ConcurrencyError('Membership');
    }

    return userId;
  });
}

/** IdPs send `email_verified` as a boolean or the string "true"/"false"; absent stays undefined. */
export function emailVerifiedClaim(raw: unknown): boolean | undefined {
  if (raw === true || raw === 'true') return true;
  if (raw === false || raw === 'false') return false;
  return undefined;
}

function absoluteCallbackUrl(request: NextRequest): string {
  const base = process.env['NEXT_PUBLIC_APP_URL'] || `${request.nextUrl.protocol}//${request.nextUrl.host}`;
  return `${base.replace(/\/$/, '')}/api/auth/sso/callback`;
}

function redirectToLogin(message: string): NextResponse {
  const base = process.env['NEXT_PUBLIC_APP_URL'] || 'http://localhost:3000';
  const url = new URL('/auth/login', base);
  url.searchParams.set('error', message);
  return NextResponse.redirect(url, 302);
}
