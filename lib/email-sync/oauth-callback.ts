/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { parseVerifiedOAuthState } from '@/lib/calendar-sync/state';
import { withUserContext } from '@/lib/db/rls';
import { saveMailboxIntegration } from './service';
import type { MailboxTokens } from './types';

const DONE = '/tenant/settings/integrations';

export interface MailboxCallbackConfig {
  integrationType: string;
  name: string;
  connectedParam: string;
  exchange(code: string, redirectUri: string): Promise<MailboxTokens>;
  profile(accessToken: string): Promise<{ emailAddress: string }>;
  redirectUri(): string;
}

/**
 * Shared OAuth callback for every mailbox provider (#4762).
 *
 * Verifies the signed state, the matching cookie, the live session and active
 * tenant membership before exchanging the code; the tenant comes from that
 * membership, never from the query string. Provider-specific pieces are in
 * `config`.
 */
export async function handleMailboxCallback(
  request: NextRequest,
  config: MailboxCallbackConfig,
): Promise<NextResponse> {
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
      .select({ tenantId: tenantMembers.tenantId, roleSlug: tenantMembers.roleSlug })
      .from(tenantMembers)
      .where(and(
        eq(tenantMembers.userId, session.id),
        eq(tenantMembers.tenantId, statePayload.tenantId),
        eq(tenantMembers.status, 'active'),
      ))
      .limit(1)
      .then((rows) => rows[0]));
    if (!membership) return NextResponse.redirect(new URL(`${DONE}?error=no_tenant`, request.url));

    // finder4 #5: the same isAdmin rule as requireAuth. The start route
    // refuses early too; this re-check covers a mailbox connected meanwhile.
    const isAdmin = membership.roleSlug === 'admin' || session.isSuperAdmin === true;
    const tokens = await config.exchange(code, config.redirectUri());
    const profile = await config.profile(tokens.accessToken);
    const saved = await saveMailboxIntegration(
      membership.tenantId,
      session.id,
      config.integrationType,
      config.name,
      { ...tokens, emailAddress: profile.emailAddress },
      { isAdmin },
    );
    if (saved === 'forbidden') {
      return NextResponse.redirect(new URL(`${DONE}?error=mailbox_owned_by_other`, request.url));
    }

    const response = NextResponse.redirect(new URL(`${DONE}?connected=${config.connectedParam}`, request.url));
    response.cookies.set('oauth_state', '', { maxAge: 0, path: '/' });
    return response;
  } catch (err) {
    void logError({ error: err, context: `tenant/email-sync/${config.connectedParam}/callback` });
    return NextResponse.redirect(new URL(`${DONE}?error=callback_failed`, request.url));
  }
}
