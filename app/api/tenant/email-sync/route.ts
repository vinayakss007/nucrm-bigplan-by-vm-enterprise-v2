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
import { getOutlookAuthUrl, isOutlookConfigured } from '@/lib/email-sync/outlook';
import {
  GMAIL_INTEGRATION_TYPE,
  OUTLOOK_MAIL_INTEGRATION_TYPE,
  disconnectMailbox,
  getMailboxIntegration,
  type MailboxConfig,
} from '@/lib/email-sync/service';

/**
 * GET /api/tenant/email-sync?provider=gmail|outlook
 *
 * #4762: starts a mailbox connection. The signed state is also stored in an
 * httpOnly cookie, which the provider's callback compares (same contract as
 * calendar-sync).
 */
const PROVIDERS = {
  gmail: { type: GMAIL_INTEGRATION_TYPE, configured: isGmailConfigured, authUrl: getGmailAuthUrl },
  outlook: { type: OUTLOOK_MAIL_INTEGRATION_TYPE, configured: isOutlookConfigured, authUrl: getOutlookAuthUrl },
} as const;
type ProviderKey = keyof typeof PROVIDERS;

const emailSyncActionSchema = z.object({
  action: z.enum(['status', 'disconnect']),
  provider: z.enum(['gmail', 'outlook']).optional(),
});

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.email');
    if (deny) return deny;

    const requested = new URL(request.url).searchParams.get('provider');
    const provider: ProviderKey = requested === 'outlook' ? 'outlook' : 'gmail';
    const config = PROVIDERS[provider];

    if (!config.configured()) {
      return NextResponse.json(apiFail('SERVICE_UNAVAILABLE', 'Email sync is not configured on this deployment'), { status: 503 });
    }

    const state = signOAuthState(`${ctx.tenantId}:${ctx.userId}:${Date.now()}`);
    const response = NextResponse.json({ authUrl: config.authUrl(state), state, provider });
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
 * Body: `{ action: 'status' | 'disconnect', provider?: 'gmail' | 'outlook' }`.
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
    const { action, provider = 'gmail' } = parsed.data;

    if (action === 'status') {
      const integration = await getMailboxIntegration(ctx.tenantId, PROVIDERS[provider].type);
      const config = (integration?.config ?? {}) as MailboxConfig;
      return NextResponse.json({
        connected: Boolean(integration),
        provider,
        emailAddress: config.emailAddress ?? null,
        syncEnabled: config.syncEnabled ?? false,
        lastSyncAt: config.lastSyncAt ?? null,
      });
    }

    if (action === 'disconnect') {
      await disconnectMailbox(ctx.tenantId, PROVIDERS[provider].type);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json(apiFail('BAD_REQUEST', 'action must be status or disconnect'), { status: 400 });
  } catch (err: unknown) {
    void logError({ error: err, context: 'tenant/email-sync POST' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Failed'), { status: 500 });
  }
});
