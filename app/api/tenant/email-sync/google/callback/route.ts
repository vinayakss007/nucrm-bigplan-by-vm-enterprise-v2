/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { exchangeGmailCode, gmailProfile, gmailRedirectUri } from '@/lib/email-sync/google';
import { GMAIL_INTEGRATION_TYPE, saveMailboxIntegration } from '@/lib/email-sync/service';
import { parseVerifiedOAuthState } from '@/lib/calendar-sync/state';
import { withApiRoute } from '@/lib/api/with-api-route';
import { withUserContext } from '@/lib/db/rls';

const DONE = '/tenant/settings/integrations';

/**
 * GET /api/tenant/email-sync/google/callback
 *
 * #4762: exchanges the OAuth code, records the mailbox address and stores the
 * tokens on the tenant's `gmail` integration. The tenant comes from verified
 * membership of the state's tenant, never from the query string alone.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const { searchParams } = new URL(request.url);
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const error = searchParams.get('error');

    if (error) return NextResponse.redirect(new URL(`${DONE}?error=${error}`, request.url));
    if (!code || !state) return NextResponse.redirect(new URL(`${DONE}?error=missing_code`, request.url));

    const statePayload = parseVerifiedOAuthState(state);
    if (!statePayload) return NextResponse.redirect(new URL(`${DONE}?error=bad_state`, request.url));

    const storedState = request.cookies.get('oauth_state')?.value;
    if (!storedState || storedState !== state) {
      return NextResponse.redirect(new URL(`${DONE}?error=bad_state`, request.url));
    }

    const sessionCookie = request.cookies.get('nucrm_session')?.value;
    if (!sessionCookie) return NextResponse.redirect(new URL(`${DONE}?error=not_authenticated`, request.url));

    // A revoked (logged-out) JWT must not be able to link a mailbox.
    const { getCurrentUserForToken } = await import('@/lib/auth/session');
    const session = await getCurrentUserForToken(sessionCookie);
    if (!session) return NextResponse.redirect(new URL(`${DONE}?error=invalid_session`, request.url));
    if (statePayload.userId !== session.id) {
      return NextResponse.redirect(new URL(`${DONE}?error=bad_state`, request.url));
    }

    const { tenantMembers } = await import('@/drizzle/schema');
    const { and, eq } = await import('drizzle-orm');
    const membership = await withUserContext(session.id, (tx) => tx
      .select({ tenantId: tenantMembers.tenantId })
      .from(tenantMembers)
      .where(and(
        eq(tenantMembers.userId, session.id),
        eq(tenantMembers.tenantId, statePayload.tenantId),
        eq(tenantMembers.status, 'active'),
      ))
      .limit(1)
      .then((rows) => rows[0]));
    if (!membership) return NextResponse.redirect(new URL(`${DONE}?error=no_tenant`, request.url));

    const tokens = await exchangeGmailCode(code, gmailRedirectUri());
    const profile = await gmailProfile(tokens.accessToken);
    await saveMailboxIntegration(
      membership.tenantId,
      session.id,
      GMAIL_INTEGRATION_TYPE,
      'Gmail',
      { ...tokens, emailAddress: profile.emailAddress },
    );

    const response = NextResponse.redirect(new URL(`${DONE}?connected=gmail`, request.url));
    response.cookies.set('oauth_state', '', { maxAge: 0, path: '/' });
    return response;
  } catch (err) {
    void logError({ error: err, context: 'tenant/email-sync/google/callback' });
    return NextResponse.redirect(new URL(`${DONE}?error=callback_failed`, request.url));
  }
});
