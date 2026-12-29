/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { createGoogleCalendarProvider } from '@/lib/calendar-sync/google';
import { saveIntegrationConfig } from '@/lib/calendar-sync/service';
import { parseVerifiedOAuthState } from '@/lib/calendar-sync/state';
import { withApiRoute } from '@/lib/api/with-api-route';
import { withUserContext } from '@/lib/db/rls';
import { runtimeAppUrlEnv } from '@/lib/app-url';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const { searchParams } = new URL(request.url);
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const error = searchParams.get('error');

    if (error) {
      return NextResponse.redirect(new URL(`/tenant/calendar?error=${error}`, request.url));
    }

    if (!code || !state) {
      return NextResponse.redirect(new URL('/tenant/calendar?error=missing_code', request.url));
    }

    const statePayload = parseVerifiedOAuthState(state);
    if (!statePayload) {
      return NextResponse.redirect(new URL('/tenant/calendar?error=bad_state', request.url));
    }

    // Verify state matches the signed one stored in the session cookie
    const storedState = request.cookies.get('oauth_state')?.value;
    if (!storedState || storedState !== state) {
      return NextResponse.redirect(new URL('/tenant/calendar?error=bad_state', request.url));
    }

    // Extract tenantId and userId from the session (not from the state parameter)
    // The session cookie contains the authenticated user's context
    const sessionCookie = request.cookies.get('nucrm_session')?.value;
    if (!sessionCookie) {
      return NextResponse.redirect(new URL('/tenant/calendar?error=not_authenticated', request.url));
    }

    // #2216: verifyToken alone would let a revoked (logged-out) JWT link an
    // OAuth calendar for up to 30 days — require a live sessions row.
    const { getCurrentUserForToken } = await import('@/lib/auth/session');
    const session = await getCurrentUserForToken(sessionCookie);
    if (!session) {
      return NextResponse.redirect(new URL('/tenant/calendar?error=invalid_session', request.url));
    }

    const userId = session.id;
    if (statePayload.userId !== userId) {
      return NextResponse.redirect(new URL('/tenant/calendar?error=bad_state', request.url));
    }

    const { tenantMembers } = await import('@/drizzle/schema');
    const { and, eq } = await import('drizzle-orm');
    const membership = await withUserContext(userId, (tx) => tx
      .select({ tenantId: tenantMembers.tenantId })
      .from(tenantMembers)
      .where(and(
        eq(tenantMembers.userId, userId),
        eq(tenantMembers.tenantId, statePayload.tenantId),
        eq(tenantMembers.status, 'active'),
      ))
      .limit(1)
      .then((rows) => rows[0]));
    if (!membership) {
      return NextResponse.redirect(new URL('/tenant/calendar?error=no_tenant', request.url));
    }
    const tenantId = membership.tenantId;

    const provider = createGoogleCalendarProvider();
    const tokens = await provider.exchangeCode(code, `${runtimeAppUrlEnv() || 'http://localhost:3000'}/api/tenant/calendar-sync/google/callback`);

    await saveIntegrationConfig(tenantId, userId, 'google', tokens);

    // Clear the OAuth state cookie
    const response = NextResponse.redirect(new URL('/tenant/calendar?connected=google', request.url));
    response.cookies.set('oauth_state', '', { maxAge: 0, path: '/' });

    return response;
  } catch (err) {
    void logError({ error: err, context: 'tenant/calendar-sync/google/callback' });
    return NextResponse.redirect(new URL('/tenant/calendar?error=callback_failed', request.url));
  }
});
