/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/tenant/whatsapp/conversations
 *
 * The inbox list the WhatsApp workspace page needs (#4620): one summary per
 * conversation with the contact it belongs to, its last message and its unread
 * count. Three flat tenant-scoped reads, shaped in lib/whatsapp/inbox.ts.
 *
 * Gated like the email inbox (`contacts.view`) and narrowed like every contact
 * read: without `contacts.view_all` the caller sees only conversations whose
 * contact is assigned to or created by them (`ownerScope`). A conversation with
 * no contact has no owner, so only `view_all` holders see it.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, whatsappConversations, whatsappMessages } from '@/drizzle/schema';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { buildInboxSummaries } from '@/lib/whatsapp/inbox';
import { ownerScope } from '@/lib/api/owner-scope';

/**
 * How many messages the preview scan reads. The thread itself is fetched per
 * conversation, so this only bounds the list previews: a conversation quieter
 * than this window shows no preview but still opens.
 */
const PREVIEW_SCAN_LIMIT = 2000;
const MAX_CONVERSATIONS = 100;

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.view');
    if (deny) return deny;

    const conversations = await db.select({
      id: whatsappConversations.id,
      contactId: whatsappConversations.contactId,
      contactName: sql<string | null>`COALESCE(NULLIF(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email})`,
      contactPhone: contacts.phone,
      whatsappFrom: whatsappConversations.whatsappFrom,
      whatsappTo: whatsappConversations.whatsappTo,
      lastMessageAt: whatsappConversations.lastMessageAt,
      messageCount: whatsappConversations.messageCount,
    })
      .from(whatsappConversations)
      .leftJoin(contacts, eq(contacts.id, whatsappConversations.contactId))
      .where(and(
        eq(whatsappConversations.tenantId, ctx.tenantId),
        isNull(whatsappConversations.deletedAt),
        ownerScope(ctx, 'contacts.view_all', contacts),
      ))
      .orderBy(desc(whatsappConversations.lastMessageAt))
      .limit(MAX_CONVERSATIONS);

    if (conversations.length === 0) {
      return NextResponse.json({ data: [] });
    }

    const ids = conversations.map((c) => c.id);

    const [recentMessages, unreadRows] = await Promise.all([
      db.select({
        conversationId: whatsappMessages.conversationId,
        content: whatsappMessages.content,
        direction: whatsappMessages.direction,
        status: whatsappMessages.status,
        createdAt: whatsappMessages.createdAt,
      })
        .from(whatsappMessages)
        .where(and(
          eq(whatsappMessages.tenantId, ctx.tenantId),
          inArray(whatsappMessages.conversationId, ids),
          isNull(whatsappMessages.deletedAt),
        ))
        .orderBy(desc(whatsappMessages.createdAt))
        .limit(PREVIEW_SCAN_LIMIT),

      db.select({
        conversationId: whatsappMessages.conversationId,
        unread: sql<number>`count(*)::int`,
      })
        .from(whatsappMessages)
        .where(and(
          eq(whatsappMessages.tenantId, ctx.tenantId),
          inArray(whatsappMessages.conversationId, ids),
          eq(whatsappMessages.direction, 'inbound'),
          isNull(whatsappMessages.readAt),
          isNull(whatsappMessages.deletedAt),
        ))
        .groupBy(whatsappMessages.conversationId),
    ]);

    const unreadByConversation = Object.fromEntries(unreadRows.map((r) => [r.conversationId, r.unread]));

    return NextResponse.json({
      data: buildInboxSummaries(conversations, recentMessages, unreadByConversation),
    });
  } catch (err) {
    return apiError(err);
  }
});
