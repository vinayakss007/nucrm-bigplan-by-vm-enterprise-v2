/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { emailLog, contacts, activities } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { checkRateLimit } from '@/lib/rate-limit';
import { logAudit } from '@/lib/audit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { sendEmail } from '@/lib/email/service';
import { escapeHtml } from '@/lib/email/escape-html';
import { renderEmailLayout } from '@/lib/email/layout';
import { z } from 'zod';

const sendSchema = z.object({
  to: z.string().email(),
  subject: z.string().min(1).max(500),
  body: z.string().max(20000).default(''),
  // Optional link so the send lands on the contact's timeline and in the log.
  contact_id: uuidIdSchema.optional().nullable(),
});

/**
 * The compose form on /tenant/emails. `/api/tenant/email/test` only proves a
 * provider is configured — it ignores the drafted subject and body. This is the
 * send that the page promises, and the sole writer of `email_log`, which is
 * what /api/tenant/email/tracking lists.
 */
export const POST = withApiRoute(async (req: NextRequest) => {
  const limited = await checkRateLimit(req, { action: 'email_manual_send', max: 10, windowMinutes: 60 });
  if (limited) return limited;

  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const permErr = requirePerm(ctx, 'contacts.edit');
    if (permErr) return permErr;

    const parsed = validateBody(sendSchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { to, subject, body, contact_id } = parsed.data;

    // A contact link is a tenant-scoped claim: verify it before writing it.
    let contact: { id: string } | null = null;
    if (contact_id) {
      const [row] = await db.select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.id, contact_id), eq(contacts.tenantId, ctx.tenantId), isNull(contacts.deletedAt)))
        .limit(1);
      if (!row) return NextResponse.json(apiFail('CONTACT_NOT_FOUND', 'Contact not found'), { status: 404 });
      contact = row;
    }

    const result = await sendEmail({
      to, tenantId: ctx.tenantId,
      subject,
      text: body,
      html: renderEmailLayout({
        bodyHtml: `<div style="white-space:pre-wrap">${escapeHtml(body)}</div>`,
        title: subject,
      }),
    });

    const [logged] = await db.insert(emailLog).values({
      tenantId: ctx.tenantId,
      contactId: contact?.id ?? null,
      fromEmail: process.env.SMTP_FROM_EMAIL ?? 'noreply@nucrm.io',
      toEmail: to,
      subject,
      body,
      status: result.success ? 'sent' : 'failed',
      provider: result.provider ?? null,
      providerMessageId: result.messageId ?? null,
      errorMessage: result.error ?? null,
      sentAt: result.success ? new Date() : null,
    }).returning({ id: emailLog.id });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: result.success ? 'email_sent' : 'email_send_failed',
      entityType: 'email',
      entityId: logged?.id,
      newData: { to, subject, provider: result.provider ?? null, error: result.error ?? null },
    });

    if (!result.success) {
      return NextResponse.json(apiFail('EMAIL_SEND_FAILED', result.error || 'Send failed'), { status: 502 });
    }

    // Put the send on the contact's timeline, the way quote/offer sends do.
    if (contact) {
      await db.insert(activities).values({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        entityType: 'contact',
        entityId: contact.id,
        contactId: contact.id,
        eventType: 'email_sent',
        description: `Email sent: ${subject}`,
      });
    }

    return NextResponse.json({ ok: true, id: logged?.id, provider: result.provider ?? null });
  } catch (err: unknown) { return apiError(err); }
});
