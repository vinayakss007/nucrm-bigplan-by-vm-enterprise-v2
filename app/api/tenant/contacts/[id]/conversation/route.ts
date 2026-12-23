/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';
import { requireAuth, type AuthContext } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import {
  callLogs,
  chatMessages,
  chatSessions,
  contacts,
  emailLog,
  emailMessages,
  emailThreads,
  emailTracking,
  leads,
  leadWarmingMessages,
  leadWarmingReplies,
  meetings,
  sequenceEnrollments,
  sequenceStepLogs,
  whatsappConversations,
  whatsappMessages,
} from '@/drizzle/schema';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { parseLimitOffset } from '@/lib/api/query-params';
import { withApiRoute } from '@/lib/api/with-api-route';
import { ownerScope } from '@/lib/api/owner-scope';
import { isEntityId } from '@/lib/id';
import {
  mergeConversationEntries,
  normalizeConversationChannel,
  normalizeConversationDirection,
  type ConversationEntry,
} from '@/lib/conversations/merge';
import { readReplyInsight } from '@/lib/replies/analysis-metadata';

/**
 * Cap on the rows read from each source. A conversation page is offset+limit
 * deep, so reading exactly that many per source is enough to answer it; beyond
 * the cap `total` is a floor rather than a lie (see `mergeConversationEntries`).
 */
const MAX_ROWS_PER_SOURCE = 500;

/**
 * Can this caller open the contact whose conversation this is?
 *
 * `contacts/[id]:82-87` answers 404 for a `sales_rep` reaching a row that is
 * neither `assigned_to` nor `created_by` them, and the timeline route in this
 * same folder applies the same rule. It asks no `contacts.view` permission:
 * there is no such permission in the catalogue (#2597), and `contacts.edit`
 * is not a read right.
 */
async function contactVisible(ctx: AuthContext, contactId: string): Promise<boolean> {
  if (!isEntityId(contactId)) return false;
  const [hit] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(
      eq(contacts.id, contactId),
      eq(contacts.tenantId, ctx.tenantId),
      isNull(contacts.deletedAt),
      ownerScope(ctx, 'contacts.view_all', contacts),
    ))
    .limit(1);
  return hit !== undefined;
}

const iso = (value: Date | null | undefined): string | null => (value ? value.toISOString() : null);

/**
 * GET /api/tenant/contacts/[id]/conversation
 *
 * One chronological stream of every message exchanged with a contact:
 * outbound email, WhatsApp both ways, warming touches and the inbound replies
 * with their AI intent analysis. Read-only; the per-record gate is the
 * contact's own.
 */
export const GET = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { id } = await params;
    if (!(await contactVisible(ctx, id))) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Contact not found'), { status: 404 });
    }

    const { searchParams } = new URL(request.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 200 });
    const perSource = Math.min(offset + limit, MAX_ROWS_PER_SOURCE);

    const [emailRows, whatsappRows, warmingRows, replyRows, trackingRows, callRows, meetingRows, chatRows, sequenceRows, mailboxRows] = await Promise.all([
      db.select({
        id: emailLog.id,
        subject: emailLog.subject,
        body: emailLog.body,
        status: emailLog.status,
        sentAt: emailLog.sentAt,
        createdAt: emailLog.createdAt,
      })
        .from(emailLog)
        .where(and(
          eq(emailLog.contactId, id),
          eq(emailLog.tenantId, ctx.tenantId),
          isNull(emailLog.deletedAt),
        ))
        .orderBy(desc(emailLog.createdAt))
        .limit(perSource),

      db.select({
        id: whatsappMessages.id,
        direction: whatsappMessages.direction,
        content: whatsappMessages.content,
        status: whatsappMessages.status,
        createdAt: whatsappMessages.createdAt,
        metadata: whatsappMessages.metadata,
      })
        .from(whatsappMessages)
        .innerJoin(whatsappConversations, eq(whatsappConversations.id, whatsappMessages.conversationId))
        .where(and(
          eq(whatsappMessages.tenantId, ctx.tenantId),
          eq(whatsappConversations.contactId, id),
          isNull(whatsappMessages.deletedAt),
        ))
        .orderBy(desc(whatsappMessages.createdAt))
        .limit(perSource),

      db.select({
        id: leadWarmingMessages.id,
        channel: leadWarmingMessages.channel,
        subject: leadWarmingMessages.subject,
        body: leadWarmingMessages.body,
        status: leadWarmingMessages.status,
        sentAt: leadWarmingMessages.sentAt,
        createdAt: leadWarmingMessages.createdAt,
      })
        .from(leadWarmingMessages)
        .where(and(
          eq(leadWarmingMessages.contactId, id),
          eq(leadWarmingMessages.tenantId, ctx.tenantId),
          isNull(leadWarmingMessages.deletedAt),
        ))
        .orderBy(desc(leadWarmingMessages.createdAt))
        .limit(perSource),

      db.select({
        id: leadWarmingReplies.id,
        channel: leadWarmingReplies.channel,
        replyContent: leadWarmingReplies.replyContent,
        receivedAt: leadWarmingReplies.receivedAt,
        createdAt: leadWarmingReplies.createdAt,
        intent: leadWarmingReplies.intent,
        sentiment: leadWarmingReplies.sentiment,
        aiSummary: leadWarmingReplies.aiSummary,
        aiSuggestedAction: leadWarmingReplies.aiSuggestedAction,
      })
        .from(leadWarmingReplies)
        .where(and(
          eq(leadWarmingReplies.contactId, id),
          eq(leadWarmingReplies.tenantId, ctx.tenantId),
          isNull(leadWarmingReplies.deletedAt),
        ))
        .orderBy(desc(leadWarmingReplies.receivedAt))
        .limit(perSource),

      db.select({
        id: emailTracking.id,
        subject: emailTracking.subject,
        openedAt: emailTracking.openedAt,
        clickedAt: emailTracking.clickedAt,
        openCount: emailTracking.openCount,
        clickCount: emailTracking.clickCount,
      })
        .from(emailTracking)
        .where(and(
          eq(emailTracking.contactId, id),
          eq(emailTracking.tenantId, ctx.tenantId),
          isNull(emailTracking.deletedAt),
        ))
        .orderBy(desc(emailTracking.sentAt))
        .limit(perSource),

      db.select({
        id: callLogs.id,
        direction: callLogs.direction,
        duration: callLogs.duration,
        notes: callLogs.notes,
        createdAt: callLogs.createdAt,
      })
        .from(callLogs)
        .where(and(
          eq(callLogs.contactId, id),
          eq(callLogs.tenantId, ctx.tenantId),
          isNull(callLogs.deletedAt),
        ))
        .orderBy(desc(callLogs.createdAt))
        .limit(perSource),

      db.select({
        id: meetings.id,
        title: meetings.title,
        status: meetings.status,
        startTime: meetings.startTime,
        createdAt: meetings.createdAt,
      })
        .from(meetings)
        .where(and(
          eq(meetings.contactId, id),
          eq(meetings.tenantId, ctx.tenantId),
          isNull(meetings.deletedAt),
        ))
        .orderBy(desc(meetings.startTime))
        .limit(perSource),

      db.select({
        id: chatMessages.id,
        senderType: chatMessages.senderType,
        content: chatMessages.content,
        createdAt: chatMessages.createdAt,
      })
        .from(chatMessages)
        .innerJoin(chatSessions, eq(chatSessions.id, chatMessages.sessionId))
        // #4623: converted_lead_id now stores a LEAD id. Join it to reach the
        // contact, and keep the legacy equality so sessions converted before
        // the fix (which stored a contact id there) still show up.
        .leftJoin(leads, eq(leads.id, chatSessions.convertedLeadId))
        .where(and(
          eq(chatMessages.tenantId, ctx.tenantId),
          or(eq(leads.contactId, id), eq(chatSessions.convertedLeadId, id)),
          isNull(chatMessages.deletedAt),
        ))
        .orderBy(desc(chatMessages.createdAt))
        .limit(perSource),

      db.select({
        id: sequenceStepLogs.id,
        status: sequenceStepLogs.status,
        executedAt: sequenceStepLogs.executedAt,
        scheduledAt: sequenceStepLogs.scheduledAt,
        createdAt: sequenceStepLogs.createdAt,
      })
        .from(sequenceStepLogs)
        .innerJoin(sequenceEnrollments, eq(sequenceEnrollments.id, sequenceStepLogs.enrollmentId))
        .where(and(
          eq(sequenceStepLogs.tenantId, ctx.tenantId),
          eq(sequenceEnrollments.contactId, id),
          isNull(sequenceStepLogs.deletedAt),
        ))
        .orderBy(desc(sequenceStepLogs.createdAt))
        .limit(perSource),

      // #4621: mailbox-synced messages (inbound replies included). The intent
      // analysis lives on the message metadata; the thread carries the contact.
      db.select({
        id: emailMessages.id,
        direction: emailMessages.direction,
        subject: emailMessages.subject,
        body: emailMessages.bodyText,
        sentAt: emailMessages.sentAt,
        createdAt: emailMessages.createdAt,
        metadata: emailMessages.metadata,
      })
        .from(emailMessages)
        .innerJoin(emailThreads, eq(emailThreads.id, emailMessages.threadId))
        .where(and(
          eq(emailMessages.tenantId, ctx.tenantId),
          eq(emailThreads.tenantId, ctx.tenantId),
          eq(emailThreads.contactId, id),
          isNull(emailMessages.deletedAt),
        ))
        .orderBy(desc(emailMessages.sentAt))
        .limit(perSource),
    ]);

    const entries: ConversationEntry[] = [
      ...emailRows.map((row): ConversationEntry => ({
        id: row.id,
        source: 'email',
        channel: 'email',
        direction: 'outbound',
        subject: row.subject,
        body: row.body ?? '',
        status: row.status,
        occurredAt: iso(row.sentAt) ?? iso(row.createdAt) ?? '',
      })),
      ...mailboxRows.map((row): ConversationEntry => {
        const insight = readReplyInsight(row.metadata);
        return {
          id: row.id,
          source: 'email',
          channel: 'email',
          direction: normalizeConversationDirection(row.direction),
          subject: row.subject,
          body: row.body ?? '',
          status: null,
          occurredAt: iso(row.sentAt) ?? iso(row.createdAt) ?? '',
          intent: insight.intent,
          sentiment: insight.sentiment,
          aiSummary: insight.aiSummary,
          suggestedAction: insight.suggestedAction,
        };
      }),
      ...whatsappRows.map((row): ConversationEntry => {
        // #4691: the inbound reply's intent analysis rides on the message
        // metadata (written by the WhatsApp webhook processor).
        const insight = readReplyInsight(row.metadata);
        return {
          id: row.id,
          source: 'whatsapp',
          channel: 'whatsapp',
          direction: normalizeConversationDirection(row.direction),
          subject: null,
          body: row.content,
          status: row.status,
          occurredAt: iso(row.createdAt) ?? '',
          intent: insight.intent,
          sentiment: insight.sentiment,
          aiSummary: insight.aiSummary,
          suggestedAction: insight.suggestedAction,
        };
      }),
      ...warmingRows.map((row): ConversationEntry => ({
        id: row.id,
        source: 'lead_warming',
        channel: normalizeConversationChannel(row.channel),
        direction: 'outbound',
        subject: row.subject,
        body: row.body,
        status: row.status,
        occurredAt: iso(row.sentAt) ?? iso(row.createdAt) ?? '',
      })),
      ...replyRows.map((row): ConversationEntry => ({
        id: row.id,
        source: 'lead_warming_reply',
        channel: normalizeConversationChannel(row.channel),
        direction: 'inbound',
        subject: null,
        body: row.replyContent,
        status: null,
        occurredAt: iso(row.receivedAt) ?? iso(row.createdAt) ?? '',
        intent: row.intent,
        sentiment: row.sentiment,
        aiSummary: row.aiSummary,
        suggestedAction: row.aiSuggestedAction,
      })),
      ...trackingRows
        .filter((row) => row.openedAt || row.clickedAt)
        .map((row): ConversationEntry => ({
          id: `tracking:${row.id}`,
          source: 'email_tracking',
          channel: 'email',
          direction: 'inbound',
          subject: row.subject,
          body: [
            row.subject ?? 'Email',
            row.openedAt ? `opened ×${row.openCount ?? 0}` : null,
            row.clickedAt ? `clicked ×${row.clickCount ?? 0}` : null,
          ].filter(Boolean).join(' · '),
          status: null,
          occurredAt: iso(row.clickedAt) ?? iso(row.openedAt) ?? '',
        })),
      ...callRows.map((row): ConversationEntry => ({
        id: row.id,
        source: 'call',
        channel: 'call',
        direction: normalizeConversationDirection(row.direction),
        subject: null,
        body: row.notes || `${row.direction} call${row.duration ? ` (${row.duration}s)` : ''}`,
        status: row.duration ? `${row.duration}s` : null,
        occurredAt: iso(row.createdAt) ?? '',
      })),
      ...meetingRows.map((row): ConversationEntry => ({
        id: row.id,
        source: 'meeting',
        channel: 'meeting',
        direction: 'outbound',
        subject: row.title,
        body: row.title,
        status: row.status,
        occurredAt: iso(row.startTime) ?? iso(row.createdAt) ?? '',
      })),
      ...chatRows.map((row): ConversationEntry => ({
        id: row.id,
        source: 'chat',
        channel: 'chat',
        direction: row.senderType === 'visitor' ? 'inbound' : 'outbound',
        subject: null,
        body: row.content,
        status: row.senderType,
        occurredAt: iso(row.createdAt) ?? '',
      })),
      ...sequenceRows.map((row): ConversationEntry => ({
        id: row.id,
        source: 'sequence',
        channel: 'sequence',
        direction: 'outbound',
        subject: null,
        body: `Sequence step ${row.status}`,
        status: row.status,
        occurredAt: iso(row.executedAt) ?? iso(row.scheduledAt) ?? iso(row.createdAt) ?? '',
      })),
    ];

    return NextResponse.json(mergeConversationEntries(entries, { limit, offset }));
  } catch (error) {
    await logError({ error, context: 'tenant/contacts/[id]/conversation GET', requestMethod: 'GET' });
    return apiError(error);
  }
});
