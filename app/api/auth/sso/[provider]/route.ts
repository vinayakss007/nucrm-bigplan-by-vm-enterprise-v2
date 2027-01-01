/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { cookieSecureForRequest } from '@/lib/auth/cookie-security';
import { apiError } from '@/lib/api-error';
import { initiateSSO, handleSSOCallback } from '@/lib/auth/sso';
import { SsoLoginRefused } from '@/lib/auth/sso/login-policy';
import { SsoAccountLinkRefused } from '@/lib/auth/sso/account-link';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { ssoCallbackBodySchema } from '@/lib/api/schemas/api-a-1';
import { getClientIp } from '@/lib/client-ip';
import { setSsoTotpChallengeCookie, SSO_TOTP_LOGIN_PATH } from '@/lib/auth/sso/login-security';
import { TWO_FACTOR_SETUP_PATH } from '@/lib/auth/two-factor-enrollment';

/**
 * GET /api/auth/sso/[provider] - Initiate SSO login
 * Redirects user to the identity provider.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  try {
    const { provider } = await params;
    const { searchParams } = new URL(req.url);
    const tenantId = searchParams.get('tenant_id');

    if (!tenantId) {
      return NextResponse.json(
        { error: 'tenant_id query parameter is required' },
        { status: 400 }
      );
    }

    const { redirectUrl, state } = await initiateSSO(tenantId, provider);

    // Set state in a cookie for CSRF protection on callback
    const response = NextResponse.redirect(redirectUrl);
    response.cookies.set('sso_state', state, {
      httpOnly: true,
      secure: cookieSecureForRequest(req),
      sameSite: 'lax',
      maxAge: 600, // 10 minutes
      path: '/',
    });
    response.cookies.set('sso_tenant_id', tenantId, {
      httpOnly: true,
      secure: cookieSecureForRequest(req),
      sameSite: 'lax',
      maxAge: 600,
      path: '/',
    });

    return response;
  } catch (err: unknown) { return apiError(err); }
}

/**
 * POST /api/auth/sso/[provider] - Handle SSO callback
 * Validates assertion/code, creates session, redirects to app.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  try {
    const { provider } = await params;
    const parsed = validateBody(ssoCallbackBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;
    const tenantId = req.cookies.get('sso_tenant_id')?.value || body.tenant_id;

    if (!tenantId) {
      return NextResponse.json(
        { error: 'tenant_id is required' },
        { status: 400 }
      );
    }

    // Validate state parameter against the stored cookie to prevent CSRF.
    // SECURITY (fail-closed): the state cookie MUST be present and MUST match
    // the state echoed back by the IdP. Previously a missing cookie caused the
    // check to be skipped entirely (fail-open CSRF).
    const expectedState = req.cookies.get('sso_state')?.value;
    if (!expectedState) {
      return NextResponse.json(
        { error: 'Missing SSO state — start the login again' },
        { status: 400 },
      );
    }
    if (!body.state || body.state !== expectedState) {
      return NextResponse.json(
        { error: 'Invalid SSO state parameter' },
        { status: 400 },
      );
    }

    const result = await handleSSOCallback(tenantId, provider, {
      code: body.code,
      SAMLResponse: body.SAMLResponse,
      state: body.state,
    }, {
      expectedState,
      // The trusted client IP, for the tenant IP allow-list (as POST_login reads it).
      ip: getClientIp(req),
    });

    // TOTP enabled: no session yet. The login page asks for the code and
    // POST /api/auth/sso/2fa completes the sign-in (lib/auth/sso/login-security.ts).
    if (result.kind === 'totp') {
      const pending = NextResponse.json({ requires_2fa: true, redirect: SSO_TOTP_LOGIN_PATH });
      pending.cookies.delete('sso_state');
      pending.cookies.delete('sso_tenant_id');
      setSsoTotpChallengeCookie(pending, result.challenge, cookieSecureForRequest(req));
      return pending;
    }

    // Clear SSO state cookies and set session cookie directly on the response.
    // NOTE: the bearer token is deliberately NOT echoed in the JSON body —
    // the httpOnly cookie is the sole session carrier. Returning it here
    // would let any XSS/client code lift the session.
    const response = NextResponse.json({
      data: {
        user_id: result.userId,
        session_id: result.sessionId,
        email: result.email,
        // Tenant policy "2FA required" + no TOTP yet: an enrollment-only session.
        ...(result.enroll ? { requires_2fa_enrollment: true, redirect: TWO_FACTOR_SETUP_PATH } : {}),
      },
    });
    response.cookies.delete('sso_state');
    response.cookies.delete('sso_tenant_id');
    response.cookies.set('nucrm_session', result.token, {
      httpOnly: true,
      secure: cookieSecureForRequest(req),
      sameSite: 'lax',
      maxAge: result.days * 24 * 60 * 60,
      path: '/',
    });

    return response;
  } catch (err: unknown) {
    // finder3 #1: an account the IdP may not sign in is a 403, not a 500.
    if (err instanceof SsoLoginRefused) {
      return NextResponse.json({ error: err.reason }, { status: 403 });
    }
    // finder3 #7: a refused account link is a 403 with the reason, not a 500.
    if (err instanceof SsoAccountLinkRefused) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return apiError(err);
  }
}
