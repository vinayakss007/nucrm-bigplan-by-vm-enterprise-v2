/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/auth/sso/2fa  { totp_token }
 *
 * The TOTP step of an SSO sign-in for a user with TOTP enabled. The SSO
 * callback verified the IdP assertion and left a signed challenge cookie
 * instead of a session (lib/auth/sso/login-security.ts). This checks the code
 * exactly as POST_login does (verifyLoginSecondFactor, the per-email and
 * per-IP lockout), re-checks the IP allow-list, then issues the session.
 */
import { NextRequest, NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { users } from '@/drizzle/schema';
import { withAuthLookupContext } from '@/lib/db/rls';
import { setSessionCookie } from '@/lib/auth/session';
import { verifyLoginSecondFactor } from '@/lib/auth/totp-login';
import { findLoginBlocks, recordFailedAttempt, recordSuccessfulLogin } from '@/lib/security/brute-force';
import { checkRateLimit } from '@/lib/rate-limit';
import { checkLoginIpAllowed } from '@/lib/ip-whitelist';
import { getClientIp } from '@/lib/client-ip';
import { logger } from '@/lib/logger';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { ssoTotpStepSchema } from '@/lib/api/schemas/auth';
import {
  clearSsoTotpChallengeCookie, issueSsoSession, readSsoTotpChallenge,
  SSO_IP_NOT_ALLOWED_MESSAGE, SSO_TOTP_COOKIE,
} from '@/lib/auth/sso/login-security';

const EXPIRED = 'Your single sign-on step expired. Sign in with SSO again.';

function expired(): NextResponse {
  const res = NextResponse.json(apiFail('SSO_2FA_EXPIRED', EXPIRED), { status: 401 });
  clearSsoTotpChallengeCookie(res);
  return res;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const challenge = await readSsoTotpChallenge(request.cookies.get(SSO_TOTP_COOKIE)?.value);
    if (!challenge) return expired();

    const parsed = validateBody(ssoTotpStepSchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;

    const ip = getClientIp(request);
    const userAgent = request.headers.get('user-agent') ?? undefined;

    // Nothing is authenticated yet: the auth-lookup context grants the read,
    // isNull(deletedAt) refuses a tombstone (#3401).
    const [user] = await withAuthLookupContext(async (tx) =>
      await tx.select({
        id: users.id, email: users.email, totpEnabled: users.totpEnabled,
        totpSecret: users.totpSecret, totpBackupCodes: users.totpBackupCodes,
      }).from(users).where(and(eq(users.id, challenge.userId), isNull(users.deletedAt))).limit(1)
    );
    // TOTP switched off (or the account removed) since the callback: start again.
    if (!user || user.totpEnabled !== true) return expired();

    // The same lockout POST_login applies at its code step.
    const blocks = await findLoginBlocks(ip, user.email);
    const block = blocks.ip.blocked ? blocks.ip : blocks.email.blocked ? blocks.email : null;
    if (block) {
      return NextResponse.json(apiFail('TOO_MANY_ATTEMPTS', 'Too many login attempts. Please try again later.', {
        blocked_until: block.blockedUntil?.toISOString(),
        retry_after: Math.ceil(((block.blockedUntil?.getTime() ?? Date.now()) - Date.now()) / 1000),
      }), { status: 429 });
    }
    const limited = await checkRateLimit(request, { action: 'login', max: 10, windowMinutes: 15 });
    if (limited) return limited;

    // The address may have changed since the callback checked it.
    const gate = await checkLoginIpAllowed(challenge.tenantId, user.id, ip);
    if (!gate.allowed) {
      await recordFailedAttempt(user.email, ip, userAgent, 'IP not in tenant allow list');
      logger.warn('SSO login denied by IP allow list', { userId: user.id, ip, tenantId: challenge.tenantId });
      const res = NextResponse.json(apiFail('ERR_IP_NOT_ALLOWED', SSO_IP_NOT_ALLOWED_MESSAGE), { status: 403 });
      clearSsoTotpChallengeCookie(res);
      return res;
    }

    const second = await verifyLoginSecondFactor(user, parsed.data.totp_token);
    if (!second.ok) {
      await recordFailedAttempt(user.email, ip, userAgent, second.reason === 'replayed' ? 'Replayed 2FA code' : 'Invalid 2FA code');
      logger.warn('SSO login failed: invalid 2FA code', { userId: user.id, ip, reason: second.reason });
      return NextResponse.json(apiFail('INVALID_2FA_CODE', 'Invalid 2FA code', { requires_2fa: true }), { status: 401 });
    }
    await recordSuccessfulLogin(user.email, ip, userAgent);

    // A user with TOTP never needs enrollment, so this is a full session.
    const session = await issueSsoSession({
      userId: user.id,
      tenantId: challenge.tenantId,
      providerId: challenge.providerId,
      ip,
      userAgent,
      enroll: false,
    });
    await setSessionCookie(session.token, session.days);
    const res = NextResponse.json({ ok: true, redirect: challenge.redirectTo });
    clearSsoTotpChallengeCookie(res);
    return res;
  } catch (err) {
    return apiError(err);
  }
}
