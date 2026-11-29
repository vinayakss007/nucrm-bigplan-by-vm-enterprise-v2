/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { PORTAL_SESSION_COOKIE, portalSessionCookieOptions } from '@/lib/portal-session';
import { requestIsHttps } from '@/lib/auth/cookie-security';

/**
 * Portal sign-out (#4116). The session of record is the httpOnly cookie
 * validated by getPortalSession(); clearing only localStorage left the
 * customer authenticated on the server. This endpoint expires that cookie.
 */
export async function POST(request: NextRequest) {
  const response = NextResponse.json({ ok: true });
  response.cookies.set(
    PORTAL_SESSION_COOKIE,
    '',
    {
      ...portalSessionCookieOptions(new Date(0), requestIsHttps(request)),
      maxAge: 0,
    },
  );
  return response;
}
