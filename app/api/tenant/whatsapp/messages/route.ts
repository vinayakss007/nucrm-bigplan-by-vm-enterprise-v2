/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/tenant/whatsapp/messages?contact_id=xxx
 * GET /api/tenant/whatsapp/messages?conversation_id=xxx
 * List WhatsApp messages for a specific contact or one inbox conversation.
 *
 * Gated like the email inbox (`contacts.view`). Without `contacts.view_all`
 * only messages of conversations whose contact is assigned to or created by
 * the caller are returned (`ownerScope`, as in contacts/[id]/conversation);
 * anything else reads as an empty thread.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, whatsappMessages, whatsappConversations } from '@/drizzle/schema';
import { eq, and, asc } from 'drizzle-orm';
import { parseLimitOffset } from '@/lib/api/query-params';
import { withApiRoute } from '@/lib/api/with-api-route';
import { ownerScope } from '@/lib/api/owner-scope';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.view');
    if (deny) return deny;

    const { searchParams } = new URL(req.url);
    const contactId = searchParams.get('contact_id');
    const conversationId = searchParams.get('conversation_id');
    const { limit } = parseLimitOffset(searchParams, { defaultLimit: 100, maxLimit: 200 });

    if (!contactId && !conversationId) {
      return NextResponse.json({ error: 'contact_id or conversation_id is required' }, { status: 400 });
    }

    // Join with conversations to filter by contact_id
    const messages = await db.select({
      id: whatsappMessages.id,
      tenantId: whatsappMessages.tenantId,
      conversationId: whatsappMessages.conversationId,
      direction: whatsappMessages.direction,
      contentType: whatsappMessages.contentType,
      content: whatsappMessages.content,
      status: whatsappMessages.status,
      delivered: whatsappMessages.delivered,
      readAt: whatsappMessages.readAt,
      createdAt: whatsappMessages.createdAt,
      metadata: whatsappMessages.metadata,
      contactId: whatsappConversations.contactId,
    })
    .from(whatsappMessages)
    .innerJoin(whatsappConversations, eq(whatsappMessages.conversationId, whatsappConversations.id))
    .leftJoin(contacts, eq(contacts.id, whatsappConversations.contactId))
    .where(and(
      eq(whatsappMessages.tenantId, ctx.tenantId),
      conversationId
        ? eq(whatsappMessages.conversationId, conversationId)
        : eq(whatsappConversations.contactId, contactId!),
      ownerScope(ctx, 'contacts.view_all', contacts),
    ))
    .orderBy(asc(whatsappMessages.createdAt))
    .limit(limit);

    return NextResponse.json({ data: messages });
 
 
  } catch (err) {
    return apiError(err);
  }
});
