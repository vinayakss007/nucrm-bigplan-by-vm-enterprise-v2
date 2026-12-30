/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * This module routes two URLs:
 *   POST /api/v1/auth/login - User login
 *   GET  /api/v1/auth/me    - Get current user
 *
 * ⚠️ DEPRECATED: Use /api/auth/* endpoints instead
 * These v1 auth handlers are kept for backward compatibility only
 * and will be removed in a future version.
 *
 * #2884: the header used to promise `POST /api/v1/auth/logout` and
 * `POST /api/v1/auth/signup` as well. They were exported as `POST_LOGOUT` and
 * `POST_SIGNUP`, which Next.js never dispatches, so those two paths have been 404s
 * for their whole history — the removals took nothing away that was reachable.
 * `/api/auth/logout` and `/api/auth/signup` are the live ones.
 */

import { logError } from '@/lib/errors-server';
import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/validate';
import { users, sessions } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { verifyPassword, createToken, hashToken, setSessionCookie, getCurrentUser } from '@/lib/auth/session';
import { verifyTOTP } from '@/lib/auth/totp';
import { limiters } from '@/lib/rate-limit';
import { handleError, ValidationError, AuthError, ErrorCode } from '@/lib/errors';
import { devLogger } from '@/lib/dev-logger';
import { getClientIp } from '@/lib/client-ip';
import { createHash } from 'crypto';
import { withAuthLookupContext, withUserContext } from '@/lib/db/rls';
import { findLoginBlocks, recordFailedAttempt, recordSuccessfulLogin } from '@/lib/security/brute-force';
import { checkLoginIpAllowed } from '@/lib/ip-whitelist';
import { apiFail } from '@/lib/api/api-envelope';
import { loginRequiresTwoFactorEnrollment } from '@/lib/auth/two-factor-policy';
import { TWO_FACTOR_ENROLLMENT_SCOPE, TWO_FACTOR_ENROLLMENT_SESSION_DAYS, TWO_FACTOR_SETUP_PATH } from '@/lib/auth/two-factor-enrollment';

// Mirrors the private SESSION_EXPIRES_DAYS in lib/auth/session.ts (the default
// createToken() lifetime); the sessions row must expire with the JWT it hashes
// so #2215's revocation path works for v1-issued tokens too.
const V1_SESSION_EXPIRES_DAYS = 30;

/**
 * POST /api/v1/auth/login
 * ⚠️ DEPRECATED: Use /api/auth/login instead
 */
export async function POST(request: NextRequest) {
  // Log deprecation warning
  void logError({ error: new Error('DEPRECATED: /api/v1/auth/login called - use /api/auth/login instead'), context: 'v1/auth login', level: 'warning', captureToSentry: false });
  
  try {
    // Rate limiting for auth endpoints.
    // #2215: use the central TRUST_PROXY-gated client IP — the old code trusted
    // the raw first x-forwarded-for entry, which nginx APPENDS to (#2219), so
    // rotating XFF per attempt let an anonymous brute-forcer skip the limiter
    // entirely.
    const ip = getClientIp(request);
    const rateCheck = await limiters.auth.check(`auth:login:${ip}`);
    
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Too many login attempts. Try again later.', code: 'RATE_LIMIT_EXCEEDED' },
        { status: 429, headers: { 'Retry-After': String(rateCheck.reset) } }
      );
    }

    const body = await readJsonBody(request);

    if (!body.email || !body.password || typeof body.email !== 'string' || typeof body.password !== 'string') {
      throw new ValidationError('email and password are required');
    }
    // Normalise once so the lockout keys match the canonical login, which
    // lowercases through loginSchema; "Admin@x.com" must share its lockout.
    const email = body.email.trim().toLowerCase();
    const userAgent = request.headers.get('user-agent') ?? undefined;

    // Per-IP and per-account brute-force lockout, same order as POST_login in
    // lib/auth/api-handlers.ts (IP first, then email). Before this, the only
    // throttle here was the 200/min per-IP limiter, so any signed-up user could
    // guess another account's password with no lockout.
    const blocks = await findLoginBlocks(ip, email);
    const block = blocks.ip.blocked ? blocks.ip : blocks.email.blocked ? blocks.email : null;
    if (block) {
      const retryAfter = Math.max(0, Math.ceil(((block.blockedUntil?.getTime() ?? Date.now()) - Date.now()) / 1000));
      return NextResponse.json(
        {
          error: blocks.ip.blocked
            ? 'Too many login attempts. Please try again later.'
            : 'Too many login attempts for this account. Please try again later.',
          code: 'RATE_LIMIT_EXCEEDED',
          blocked_until: block.blockedUntil?.toISOString(),
          retry_after: retryAfter,
        },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      );
    }

    // Find user by email
    //
    // #3288: this is the same read the password-reset route got wrong, and it is a
    // login endpoint. `users` has no SELECT policy an unprivileged connection can
    // satisfy — users_read_self needs app.current_user, users_super_admin_read
    // needs app.is_super_admin, and neither exists before anybody has signed in —
    // so on the bare pool (`lib/db/pool.ts` clears every app.* GUC on acquire and
    // release) this matched zero rows for every address. The handler then threw
    // AUTH_INVALID_CREDENTIALS before `verifyPassword` ever ran, which means a
    // correct password was refused with the same generic message as a wrong one and
    // nothing in the logs distinguished the two. users_auth_lookup (0088) is the
    // shipped arm for exactly this read; it is transaction-local, SELECT-only, and
    // names no credential because this lookup is by email, not by a bearer value.
    const [user] = await withAuthLookupContext(async (tx) =>
      await tx.select({
        id: users.id,
        email: users.email,
        passwordHash: users.passwordHash,
        isSuperAdmin: users.isSuperAdmin,
        emailVerified: users.emailVerified,
        totpEnabled: users.totpEnabled,
        totpSecret: users.totpSecret,
        totpBackupCodes: users.totpBackupCodes,
        lastTenantId: users.lastTenantId,
      })
      .from(users)
      .where(and(
        eq(sql`lower(${users.email})`, email),
        sql`${users.deletedAt} IS NULL`
      ))
      .limit(1)
    );

    if (!user) {
      await recordFailedAttempt(email, ip, userAgent, 'Invalid credentials');
      devLogger.auth('Login', false, email);
      throw new AuthError('Invalid credentials', ErrorCode.AUTH_INVALID_CREDENTIALS);
    }

    // Verify password
    const valid = await verifyPassword(body.password, user.passwordHash || '');
    if (!valid) {
      await recordFailedAttempt(email, ip, userAgent, 'Invalid credentials');
      devLogger.auth('Login', false, email);
      throw new AuthError('Invalid credentials', ErrorCode.AUTH_INVALID_CREDENTIALS);
    }

    // #15: the tenant's sign-in IP allow-list, checked before a session exists,
    // exactly as the canonical login does. This route used to skip it, so a
    // known password worked from any address.
    if (user.lastTenantId) {
      const gate = await checkLoginIpAllowed(user.lastTenantId, user.id, ip);
      if (!gate.allowed) {
        await recordFailedAttempt(email, ip, userAgent, 'IP not in tenant allow list');
        devLogger.auth('Login', false, email);
        // New error bodies use the {ok:false, error:{code,message}} envelope (#3408).
        return NextResponse.json(
          apiFail('ERR_IP_NOT_ALLOWED', "Your IP address isn't on this workspace's allow list. Contact your administrator."),
          { status: 403 }
        );
      }
    }

    await recordSuccessfulLogin(email, ip, userAgent);

    // Check email verification
    if (!user.emailVerified) {
      throw new AuthError('Please verify your email', ErrorCode.AUTH_EMAIL_NOT_VERIFIED);
    }

    // #2215: 2FA is now enforced here, matching the canonical login pipeline
    // (lib/auth/api-handlers.ts). Without it this deprecated route was a
    // 2FA-free back door: password-only even for users with TOTP enabled.
    if (user.totpEnabled) {
      const totpToken = body.totp_token;
      if (!totpToken) {
        return NextResponse.json({ requires_2fa: true, email: user.email });
      }
      let valid = verifyTOTP(user.totpSecret ?? '', String(totpToken));
      if (!valid && user.totpBackupCodes) {
        const incoming = createHash('sha256').update(String(totpToken).toUpperCase()).digest('hex');
        const codes: string[] = typeof user.totpBackupCodes === 'string' ? JSON.parse(user.totpBackupCodes) : (user.totpBackupCodes as string[]);
        if (codes.includes(incoming)) {
          valid = true;
          await withUserContext(user.id, async (tx) =>
            await tx.update(users)
              .set({ totpBackupCodes: codes.filter((x: string) => x !== incoming) })
              .where(eq(users.id, user.id))
          ).catch((e) => devLogger.warn('[v1 auth] Failed to update backup codes', e));
        }
      }
      if (!valid) {
        devLogger.auth('Login', false, email);
        return NextResponse.json({ error: 'Invalid 2FA code', requires_2fa: true }, { status: 401 });
      }
    }

    // #5303: the tenant "2FA required" policy, same decision as POST_login. A
    // user without TOTP past the grace period gets an enrollment-only session.
    const enroll = await loginRequiresTwoFactorEnrollment(user);
    const sessionDays = enroll ? TWO_FACTOR_ENROLLMENT_SESSION_DAYS : V1_SESSION_EXPIRES_DAYS;

    // Create JWT token
    const token = await createToken(user.id, sessionDays, enroll ? TWO_FACTOR_ENROLLMENT_SCOPE : undefined);

    // #2215: persist the session row (token hash + expiry), which the old v1
    // handler never did. A JWT with no public.sessions row is invisible to
    // session revocation — logout/admin-kill switches could never invalidate a
    // token minted here. Mirrors the canonical login's insert (scoped via
    // withUserContext because the sessions RLS policy is keyed on
    // app.current_user, which a pre-auth connection lacks).
    const tokenHash = await hashToken(token);
    await withUserContext(user.id, async (tx) => {
      await tx.insert(sessions).values({
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + sessionDays * 24 * 60 * 60 * 1000),
        ipAddress: ip,
        userAgent: userAgent?.slice(0, 255),
      });
    });

    // Set session cookie
    await setSessionCookie(token, sessionDays);

    // Log successful login
    devLogger.auth('Login', true, email, user.id);

    return NextResponse.json({
      ...(enroll ? { requires_2fa_enrollment: true, redirect: TWO_FACTOR_SETUP_PATH } : {}),
      data: {
        user: {
          id: user.id,
          email: user.email,
          is_super_admin: user.isSuperAdmin,
        },
      },
    });
  } catch (error) {
    devLogger.error(error as Error, 'POST /api/v1/auth/login');
    return handleError(error);
  }
}

/**
 * GET /api/v1/auth/me
 */
export async function GET(_request: NextRequest) {
  try {
    const user = await getCurrentUser();

    if (!user) {
      return NextResponse.json({ data: null });
    }

    return NextResponse.json({
      data: {
        user: {
          id: user.id,
          email: user.email,
          is_super_admin: user.isSuperAdmin,
        },
      },
    });
  } catch (error) {
    return handleError(error);
  }
}
