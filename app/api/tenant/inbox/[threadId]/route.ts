/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { can, requireAuth, requirePerm, type AuthContext } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, emailMessages, emailThreads, integrations } from '@/drizzle/schema';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { withApiRoute } from '@/lib/api/with-api-route';
import { isEntityId } from '@/lib/id';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { escapeHtml } from '@/lib/email/escape-html';
import { counterpartyEmail, replySubject } from '@/lib/email-sync/inbox';
import { stripTenantId } from '@/lib/api/strip-tenant-id';
import { inboxThreadScope } from '@/lib/email-sync/access';

const replySchema = z.object({ body: z.string().trim().min(1).max(20_000) });

/**
 * The thread, if the caller may see it (finder4 #5). A thread outside the
 * caller's inbox scope answers 404 on every verb, like an unknown id.
 */
async function loadThread(ctx: AuthContext, threadId: string) {
  const [thread] = await db
    .select()
    .from(emailThreads)
    .where(and(
      eq(emailThreads.id, threadId),
      eq(emailThreads.tenantId, ctx.tenantId),
      isNull(emailThreads.deletedAt),
      await inboxThreadScope(ctx),
    ))
    .limit(1);
  return thread ?? null;
}

/** GET /api/tenant/inbox/[threadId] - thread plus its messages, oldest first. */
export const GET = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ threadId: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.view');
    if (deny) return deny;

    const { threadId } = await params;
    if (!isEntityId(threadId)) return NextResponse.json(apiFail('NOT_FOUND', 'Thread not found'), { status: 404 });

    const thread = await loadThread(ctx, threadId);
    if (!thread) return NextResponse.json(apiFail('NOT_FOUND', 'Thread not found'), { status: 404 });

    const messages = await db
      .select({
        id: emailMessages.id,
        direction: emailMessages.direction,
        fromEmail: emailMessages.fromEmail,
        toEmails: emailMessages.toEmails,
        subject: emailMessages.subject,
        bodyText: emailMessages.bodyText,
        sentAt: emailMessages.sentAt,
        isRead: emailMessages.isRead,
      })
      .from(emailMessages)
      .where(and(
        eq(emailMessages.tenantId, ctx.tenantId),
        eq(emailMessages.threadId, threadId),
        isNull(emailMessages.deletedAt),
      ))
      .orderBy(asc(emailMessages.sentAt));

    // `canReply` lets the page hide the reply box from members the POST would refuse.
    return NextResponse.json({
      data: { thread: stripTenantId(thread), messages, canReply: can(ctx, 'contacts.email') },
    });
  } catch (err) {
    return apiError(err);
  }
});

/** PATCH /api/tenant/inbox/[threadId] - mark the thread read. */
export const PATCH = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ threadId: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.edit');
    if (deny) return deny;

    const { threadId } = await params;
    if (!isEntityId(threadId)) return NextResponse.json(apiFail('NOT_FOUND', 'Thread not found'), { status: 404 });

    if (!(await loadThread(ctx, threadId))) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Thread not found'), { status: 404 });
    }

    const [updated] = await db
      .update(emailThreads)
      .set({ unreadCount: 0, updatedAt: new Date() })
      .where(and(eq(emailThreads.id, threadId), eq(emailThreads.tenantId, ctx.tenantId), isNull(emailThreads.deletedAt)))
      .returning({ id: emailThreads.id });
    if (!updated) return NextResponse.json(apiFail('NOT_FOUND', 'Thread not found'), { status: 404 });

    await db
      .update(emailMessages)
      .set({ isRead: true, updatedAt: new Date() })
      .where(and(eq(emailMessages.threadId, threadId), eq(emailMessages.tenantId, ctx.tenantId)));

    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
});

/** POST /api/tenant/inbox/[threadId] - reply from the connected mailbox. */
export const POST = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ threadId: string }> }) => {
  try {
    const limited = await rateLimitMutating(request, 'inbox', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.email');
    if (deny) return deny;

    const { threadId } = await params;
    if (!isEntityId(threadId)) return NextResponse.json(apiFail('NOT_FOUND', 'Thread not found'), { status: 404 });

    const parsed = validateBody(replySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;

    const thread = await loadThread(ctx, threadId);
    if (!thread) return NextResponse.json(apiFail('NOT_FOUND', 'Thread not found'), { status: 404 });

    const prior = await db
      .select({ direction: emailMessages.direction, fromEmail: emailMessages.fromEmail })
      .from(emailMessages)
      .where(and(eq(emailMessages.tenantId, ctx.tenantId), eq(emailMessages.threadId, threadId)))
      .orderBy(asc(emailMessages.sentAt));

    const [contact] = thread.contactId
      ? await db.select({ email: contacts.email }).from(contacts).where(eq(contacts.id, thread.contactId)).limit(1)
      : [];
    const to = counterpartyEmail(contact?.email, prior);
    if (!to) return NextResponse.json(apiFail('BAD_REQUEST', 'Thread has no recipient'), { status: 400 });

    const [mailbox] = await db
      .select({ config: integrations.config })
      .from(integrations)
      .where(and(eq(integrations.id, thread.mailboxId), eq(integrations.tenantId, ctx.tenantId)))
      .limit(1);
    const fromEmail = ((mailbox?.config ?? {}) as { emailAddress?: string }).emailAddress ?? '';

    const subject = replySubject(thread.subject);
    const sent = await sendEmail({
      to, tenantId: ctx.tenantId,
      subject,
      html: renderEmailLayout({ bodyHtml: `<div>${escapeHtml(parsed.data.body).replace(/\n/g, '<br>')}</div>` }),
    });
    if (!sent.success) {
      return NextResponse.json(apiFail('BAD_GATEWAY', sent.error ?? 'email provider rejected the reply'), { status: 502 });
    }

    const sentAt = new Date();
    await db.transaction(async (tx) => {
      await tx.insert(emailMessages).values({
        tenantId: ctx.tenantId,
        threadId,
        mailboxId: thread.mailboxId,
        providerMessageId: `outbound:${randomUUID()}`,
        direction: 'outbound',
        fromEmail,
        toEmails: [to],
        ccEmails: [],
        subject,
        bodyText: parsed.data.body,
        sentAt,
        isRead: true,
      });
      await tx
        .update(emailThreads)
        .set({ lastMessageAt: sentAt, messageCount: sql`${emailThreads.messageCount} + 1`, updatedAt: sentAt })
        .where(and(eq(emailThreads.id, threadId), eq(emailThreads.tenantId, ctx.tenantId)));
    });

    return NextResponse.json({ ok: true, to }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
});
