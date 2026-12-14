/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Pure shaping for the WhatsApp inbox (#4620).
 *
 * The route reads three flat lists (conversations, recent messages, unread
 * counts) in one tenant transaction; this module turns them into one summary
 * per conversation without a query per row.
 */

export interface InboxConversationRow {
  id: string;
  contactId: string | null;
  contactName: string | null;
  contactPhone: string | null;
  whatsappFrom: string;
  whatsappTo: string;
  lastMessageAt: Date | null;
  messageCount: number | null;
}

export interface InboxMessageRow {
  conversationId: string;
  content: string;
  direction: string;
  status: string;
  createdAt: Date | null;
}

export interface InboxSummary {
  id: string;
  contactId: string | null;
  contactName: string | null;
  lastMessageAt: string | null;
  messageCount: number;
  lastMessage: { content: string; direction: string; status: string; createdAt: string | null } | null;
  unread: number;
  /** The customer's number to send to, whichever side created the conversation. */
  replyTo: string;
}

/**
 * Build one row per conversation.
 *
 * `messages` may contain many rows per conversation and must be newest-first;
 * the first row seen for a conversation is its last message. `replyTo` prefers
 * the contact's phone, then falls back to the number the last message came from
 * (inbound) or went to (outbound), so a conversation created by our own send is
 * still replyable.
 */
export function buildInboxSummaries(
  conversations: InboxConversationRow[],
  messages: InboxMessageRow[],
  unreadByConversation: Record<string, number> = {},
): InboxSummary[] {
  const lastByConversation = new Map<string, InboxMessageRow>();
  for (const message of messages) {
    if (!lastByConversation.has(message.conversationId)) {
      lastByConversation.set(message.conversationId, message);
    }
  }

  return conversations
    .map((conversation): InboxSummary => {
      const last = lastByConversation.get(conversation.id) ?? null;
      const replyTo = conversation.contactPhone
        || (last?.direction === 'inbound' ? conversation.whatsappFrom : conversation.whatsappTo);
      const lastAt = last?.createdAt ?? conversation.lastMessageAt;

      return {
        id: conversation.id,
        contactId: conversation.contactId,
        contactName: conversation.contactName,
        lastMessageAt: lastAt ? lastAt.toISOString() : null,
        messageCount: conversation.messageCount ?? 0,
        lastMessage: last
          ? {
              content: last.content,
              direction: last.direction,
              status: last.status,
              createdAt: last.createdAt ? last.createdAt.toISOString() : null,
            }
          : null,
        unread: unreadByConversation[conversation.id] ?? 0,
        replyTo,
      };
    })
    .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
}
