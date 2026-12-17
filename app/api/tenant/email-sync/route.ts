/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { apiFail } from '@/lib/api/api-envelope';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { signOAuthState } from '@/lib/calendar-sync/state';
import { cookieSecureForRequest } from '@/lib/auth/cookie-security';
import { withApiRoute } from '@/lib/api/with-api-route';
import { getGmailAuthUrl, isGmailConfigured } from '@/lib/email-sync/google';
import {
  GMAIL_INTEGRATION_TYPE,
  disconnectMailbox,
  getMailboxIntegration,
  type MailboxConfig,
} from '@/lib/email-sync/service';

/**
 * GET /api/tenant/email-sync
 *
 * #4762: starts the Gmail mailbox connection. The signed state is also stored
 * in an httpOnly cookie, which the callback compares (same contract as
 * calendar-sync).
 */
const emailSyncActionSchema = z.object({ action: z.enum(['status', 'disconnect']) });

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.email');
    if (deny) return deny;

    if (!isGmailConfigured()) {
      return NextResponse.json(apiFail('SERVICE_UNAVAILABLE', 'Email sync is not configured on this deployment'), { status: 503 });
    }

    const state = signOAuthState(`${ctx.tenantId}:${ctx.userId}:${Date.now()}`);
    const response = NextResponse.json({ authUrl: getGmailAuthUrl(state), state, provider: 'gmail' });
    response.cookies.set('oauth_state', state, {
      httpOnly: true,
      secure: cookieSecureForRequest(request),
      sameSite: 'lax',
      path: '/',
      maxAge: 600,
    });
    return response;
  } catch (err: unknown) {
    void logError({ error: err, context: 'tenant/email-sync GET' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Failed to start the mailbox connection'), { status: 500 });
  }
});

/**
 * POST /api/tenant/email-sync
 *
 * Body: `{ action: 'status' | 'disconnect' }`.
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'emailSync', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.email');
    if (deny) return deny;

    const parsed = validateBody(emailSyncActionSchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { action } = parsed.data;

    if (action === 'status') {
      const integration = await getMailboxIntegration(ctx.tenantId, GMAIL_INTEGRATION_TYPE);
      const config = (integration?.config ?? {}) as MailboxConfig;
      return NextResponse.json({
        connected: Boolean(integration),
        provider: 'gmail',
        emailAddress: config.emailAddress ?? null,
        syncEnabled: config.syncEnabled ?? false,
        lastSyncAt: config.lastSyncAt ?? null,
      });
    }

    if (action === 'disconnect') {
      await disconnectMailbox(ctx.tenantId, GMAIL_INTEGRATION_TYPE);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json(apiFail('BAD_REQUEST', 'action must be status or disconnect'), { status: 400 });
  } catch (err: unknown) {
    void logError({ error: err, context: 'tenant/email-sync POST' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Failed'), { status: 500 });
  }
});
