/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Turn a real inbound message into a warming reply row (#4622).
 *
 * The AI reply pipeline (`processIncomingReply`) and its cron
 * (`analyzeUnprocessedReplies`) already existed, but replies only entered it
 * through a manual API call. Inbound WhatsApp was stored as a message and
 * never matched back to the warming touch it answered.
 *
 * This writes the raw reply with `ai_analyzed: false` inside the webhook's
 * tenant transaction. The existing cron does the AI analysis, campaign
 * counters, owner notification and follow-up task afterwards, so no external
 * AI call runs inside the webhook transaction.
 */
import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import { leadWarmingMessages, leadWarmingReplies } from '@/drizzle/schema';
import type { RlsTransaction } from '@/lib/db/rls';

/** How far back a warming touch can be and still be considered the one answered. */
export const WARMING_REPLY_MATCH_DAYS = 30;

export interface InboundWarmingReply {
  tenantId: string;
  contactId: string;
  channel: 'email' | 'whatsapp' | 'sms';
  content: string;
  externalMessageId?: string;
}

/**
 * Record the reply against the contact's most recent warming message on the
 * same channel. Returns the new reply id, or null when nothing recent was sent
 * (the message is then just an ordinary conversation entry).
 *
 * Idempotency is the caller's inbound dedupe (the WhatsApp processor skips a
 * provider message id it already stored), so a redelivery cannot insert twice.
 */
export async function recordWarmingReplyFromInbound(
  tx: RlsTransaction,
  input: InboundWarmingReply,
): Promise<string | null> {
  const since = new Date(Date.now() - WARMING_REPLY_MATCH_DAYS * 24 * 60 * 60 * 1000);

  const [message] = await tx
    .select({ id: leadWarmingMessages.id })
    .from(leadWarmingMessages)
    .where(and(
      eq(leadWarmingMessages.tenantId, input.tenantId),
      eq(leadWarmingMessages.contactId, input.contactId),
      eq(leadWarmingMessages.channel, input.channel),
      gte(leadWarmingMessages.createdAt, since),
      isNull(leadWarmingMessages.deletedAt),
    ))
    .orderBy(desc(leadWarmingMessages.createdAt))
    .limit(1);

  if (!message) return null;

  const [reply] = await tx
    .insert(leadWarmingReplies)
    .values({
      tenantId: input.tenantId,
      messageId: message.id,
      contactId: input.contactId,
      channel: input.channel,
      replyContent: input.content,
      receivedAt: new Date(),
      aiAnalyzed: false,
      metadata: input.externalMessageId ? { external_message_id: input.externalMessageId } : {},
    })
    .returning({ id: leadWarmingReplies.id });

  return reply?.id ?? null;
}
