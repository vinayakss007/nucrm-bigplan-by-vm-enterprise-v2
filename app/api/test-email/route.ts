/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { redactEmail } from '@/lib/logger/pii';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { checkRateLimit } from '@/lib/rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { testEmailBodySchema } from '@/lib/api/schemas/rest-5';
import { requireAuth } from '@/lib/auth/middleware';
import { valueIsUnfilledTemplateToken } from '@/lib/env';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logger } from '@/lib/logger';

/** Constant-time string comparison to prevent timing attacks */
function timingSafeEqual(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  const aPadded = a.padEnd(maxLen, '\0');
  const bPadded = b.padEnd(maxLen, '\0');
  let result = 0;
  for (let i = 0; i < maxLen; i++) {
    result |= aPadded.charCodeAt(i) ^ bPadded.charCodeAt(i);
  }
  return result === 0 && a.length === b.length;
}

/**
 * Gate the test-email endpoint:
 * - Requires an authenticated session (401 otherwise)
 * - Requires ctx.isAdmin (403 otherwise)
 * - If SETUP_KEY is configured, the 'x-setup-key' header must match (403 otherwise)
 * - If SETUP_KEY is unset, only superadmins may proceed (403 otherwise)
 */
async function guardTestEmail(request: NextRequest): Promise<NextResponse | null> {
  const auth = await requireAuth(request);
  if (auth instanceof NextResponse) return auth;

  if (!auth.isAdmin) {
    return NextResponse.json({ error: 'Admin privileges required' }, { status: 403 });
  }

  const setupKey = process.env['SETUP_KEY'];
  // #3374: a template token is not a configured key. Left as-is it would rank a
  // plain admin who copy-pasted `<<<REQUIRED>>>` above the super-admin rule that
  // applies when nobody has set the variable at all.
  if (setupKey && !valueIsUnfilledTemplateToken(setupKey)) {
    const provided = request.headers.get('x-setup-key') || '';
    if (!provided || !timingSafeEqual(provided, setupKey)) {
      return NextResponse.json({ error: 'Invalid or missing x-setup-key header' }, { status: 403 });
    }
  } else if (!auth.isSuperAdmin) {
    return NextResponse.json({ error: 'Super admin privileges required' }, { status: 403 });
  }

  return null;
}

/**
 * Test Email Endpoint
 *
 * Use this to test if email is working.
 * Requires: authenticated admin session + (SETUP_KEY header match | superadmin).
 *
 * Usage:
 * curl -X POST http://localhost:3000/api/test-email \
 *   -H "Content-Type: application/json" \
 *   -H "x-setup-key: $SETUP_KEY" \
 *   -d '{"to":"your-email@example.com"}'
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await checkRateLimit(request, { action: 'test-email', max: 5, windowMinutes: 60 });
    if (limited) return limited;

    const denied = await guardTestEmail(request);
    if (denied) return denied;

    const parsed = validateBody(testEmailBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const to = parsed.data.to;
    
    logger.info('[TestEmail] Sending test email', { to: redactEmail(to) }); // #4511: masked, was raw console.log
    
    const result = await sendEmail({
      to,
      subject: '🧪 NuCRM Email Test',
      html: renderEmailLayout({ bodyHtml: `
        <div style="font-family:sans-serif;max-width:520px;margin:0 auto">
          <div style="height:4px;background:linear-gradient(90deg,#7c3aed,#4f46e5);border-radius:4px 4px 0 0"></div>
          <div style="padding:40px 32px;background:#fff;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 12px 12px">
            <h2 style="margin:0 0 8px;color:#111827">🧪 Email Test Successful!</h2>
            <p style="color:#6b7280;margin:0 0 24px">
              Your NuCRM email system is working correctly. This is a test email.
            </p>
            <div style="background:#f3f4f6;padding:16px;border-radius:8px;margin-bottom:24px">
              <p style="margin:0;font-size:14px;color:#6b7280">
                <strong>Sent at:</strong> ${new Date().toLocaleString()}<br/>
                <strong>To:</strong> ${to}<br/>
                <strong>Provider:</strong> Brevo SMTP
              </p>
            </div>
            <p style="color:#9ca3af;font-size:12px;margin-top:24px">
              If you received this, your email system is configured correctly!
            </p>
          </div>
        </div>
      ` }),
      text: `🧪 Email Test Successful!\n\nYour NuCRM email system is working correctly.\nSent at: ${new Date().toLocaleString()}\nTo: ${to}`,
    });
    
    if (result.success) {
      return NextResponse.json({ 
        ok: true, 
        message: 'Test email sent successfully!',
        provider: result.provider,
      });
    } else {
      return NextResponse.json({ 
        error: result.error || 'Failed to send',
        details: 'Check console for Brevo error details',
      }, { status: 500 });
    }
    
 
 
  } catch (err: unknown) {
    void logError({ error: err, context: 'test-email' });
    return NextResponse.json({
      error: 'Email test failed',
    }, { status: 500 });
  }
});

export const GET = withApiRoute(async (request: NextRequest) => {
  const denied = await guardTestEmail(request);
  if (denied) return denied;

  return NextResponse.json({
    message: 'Email test endpoint',
    usage: 'POST with { "to": "your@email.com" }',
    configured: !!(process.env.BREVO_SMTP_HOST && process.env.BREVO_SMTP_USER),
  });
});
