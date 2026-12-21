/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { getEmailProviderStatus } from '@/lib/email/service';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';

/**
 * GET /api/tenant/email/status
 *
 * The real provider state for the Email Settings page. It used to hardcode a
 * green "Email provider configured" badge whether or not RESEND_API_KEY /
 * SMTP_HOST existed, so a workspace with no provider saw a healthy checkmark
 * right up until its invites and password resets silently failed.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const denied = requirePerm(ctx, 'settings.view');
    if (denied) return denied;

    return NextResponse.json({ data: getEmailProviderStatus() });
  } catch (err) {
    void logError({ error: err, context: 'tenant/email/status GET' });
    return NextResponse.json(apiFail('EMAIL_STATUS_READ_FAILED', 'Failed to read email provider status'), { status: 500 });
  }
});
