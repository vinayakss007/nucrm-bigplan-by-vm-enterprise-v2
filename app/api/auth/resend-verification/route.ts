/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { users, emailVerifications } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';
import { randomBytes, createHash } from 'crypto';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { checkRateLimit } from '@/lib/rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { escapeHtml } from '@/lib/email/escape-html';
import { runtimeAppUrlEnv } from '@/lib/app-url';

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await checkRateLimit(request, { action:'resend_verification', max:3, windowMinutes:60 });
    if (limited) return limited;
    
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const user = await db.query.users.findFirst({
      columns: { email: true, fullName: true, emailVerified: true },
      where: eq(users.id, ctx.userId)
    });

    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });
    if (user.emailVerified) return NextResponse.json({ error: 'Email already verified' }, { status: 400 });

    const token = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(token).digest('hex');

    await db.insert(emailVerifications).values({
      userId: ctx.userId,
      tokenHash: hash,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    const url = `${runtimeAppUrlEnv()}/auth/verify-email?token=${token}`;
    
    const sent = await sendEmail({
      to: user.email,
      subject: 'Verify your NuCRM email address',
      html: renderEmailLayout({ bodyHtml: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto"><div style="height:4px;background:linear-gradient(90deg,#7c3aed,#4f46e5);border-radius:4px 4px 0 0"></div><div style="padding:40px 32px;background:#fff;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 12px 12px"><h2 style="margin:0 0 8px;color:#111827">Verify your email</h2><p style="color:#6b7280;margin:0 0 24px">Hi ${escapeHtml(String(user.fullName ?? 'there'))}, click below to verify your NuCRM account.</p><a href="${url}" style="display:inline-block;background:#7c3aed;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600">Verify Email →</a><p style="color:#9ca3af;font-size:12px;margin-top:24px">Link expires in 24 hours.</p></div></div>` }),
      text: `Verify your NuCRM email: ${url}`,
    });

    // #2126: `sendEmail` reports failure as a returned result and does not throw,
    // so awaiting and discarding it made a rejected send look delivered. The
    // verification row above is real either way, so the answer keeps the two
    // claims apart — `ok` for the record, `email_failed` for the delivery —
    // matching `app/api/tenant/invite/send/route.ts`.
    return NextResponse.json({ ok: true, email_failed: !sent?.success });
 
 
  } catch (err) { 
    return apiError(err); 
  }
});
