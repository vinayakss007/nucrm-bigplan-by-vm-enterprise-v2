/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
import { apiError } from '@/lib/api-error';
 * POST /api/tenant/integrations/telegram/test
 * Send a test Telegram message to verify bot token and chat ID
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { requireAuth } from '@/lib/auth/middleware';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { telegramTestBodySchema } from '@/lib/api/schemas/api-b-2';
import { withApiRoute } from '@/lib/api/with-api-route';

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'integrations', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // #3000: connector test relays to api.telegram.org with a caller-supplied
    // bot token and stamps the tenant id into the message — admin-only, like
    // the integrations POST twin (integrations/route.ts:76).
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const parsed = validateBody(telegramTestBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { bot_token, chat_id } = parsed.data;

    const response = await fetch(`https://api.telegram.org/bot${bot_token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id,
        text: `✅ NuCRM Telegram integration test — this is working correctly!\n\nTenant: ${ctx.tenantId}\nTime: ${new Date().toISOString()}`,
        parse_mode: 'HTML',
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json(
        { error: data.description || 'Failed to send test message' },
        { status: 400 }
      );
    }

    return NextResponse.json({ ok: true, message: 'Test message sent successfully' });
 
 
 
  } catch (err: unknown) {
    void logError({ error: err, context: 'tenant/integrations/telegram/test' });
    return NextResponse.json({ error: 'Failed to send test message' }, { status: 500 });
  }
});
