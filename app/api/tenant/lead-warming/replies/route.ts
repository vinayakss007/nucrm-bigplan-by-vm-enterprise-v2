/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET  /api/tenant/lead-warming/replies — List reply analyses with intent
 * POST /api/tenant/lead-warming/replies — Manually submit a reply for analysis
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, can } from '@/lib/auth/middleware';
import { apiError } from '@/lib/api-error';
import { requireAiFeature } from '@/lib/ai/plan-gate';
import { db } from '@/drizzle/db';
import { leadWarmingReplies, leadWarmingMessages } from '@/drizzle/schema/lead-warming';
import { contacts } from '@/drizzle/schema';
import { eq, and, desc, sql } from 'drizzle-orm';
import { processIncomingReply } from '@/lib/lead-warming/reply-analyzer';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { leadWarmingReplyBodySchema } from '@/lib/api/schemas/api-b-2';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const gate = await requireAiFeature(ctx, 'ai_lead_warming');
    if (gate) return gate;

    if (!can(ctx, 'automations.view')) {
      return NextResponse.json({ error: 'Permission denied' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const intent = searchParams.get('intent');
    const campaignId = searchParams.get('campaign_id');
    const contactId = searchParams.get('contact_id');
    const { limit } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });

    const conditions = [eq(leadWarmingReplies.tenantId, ctx.tenantId)];
    if (intent) conditions.push(eq(leadWarmingReplies.intent, intent));
    if (campaignId) conditions.push(eq(leadWarmingReplies.campaignId, campaignId));
    // Record-scoped read for the shared Next Action block (#4710).
    if (contactId) conditions.push(eq(leadWarmingReplies.contactId, contactId));

    const replies = await db.select({
      id: leadWarmingReplies.id,
      channel: leadWarmingReplies.channel,
      replyContent: leadWarmingReplies.replyContent,
      receivedAt: leadWarmingReplies.receivedAt,
      intent: leadWarmingReplies.intent,
      intentConfidence: leadWarmingReplies.intentConfidence,
      sentiment: leadWarmingReplies.sentiment,
      sentimentScore: leadWarmingReplies.sentimentScore,
      aiSummary: leadWarmingReplies.aiSummary,
      aiSuggestedAction: leadWarmingReplies.aiSuggestedAction,
      aiExtractedEntities: leadWarmingReplies.aiExtractedEntities,
      requiresFollowUp: leadWarmingReplies.requiresFollowUp,
      followUpCreated: leadWarmingReplies.followUpCreated,
      ownerNotified: leadWarmingReplies.ownerNotified,
      contactId: leadWarmingReplies.contactId,
      contactName: sql<string>`COALESCE(${contacts.firstName} || ' ' || ${contacts.lastName}, ${contacts.email}, 'Unknown')`,
    })
    .from(leadWarmingReplies)
    .leftJoin(contacts, eq(leadWarmingReplies.contactId, contacts.id))
    .where(and(...conditions))
    .orderBy(desc(leadWarmingReplies.receivedAt))
    .limit(limit);

    return NextResponse.json({ data: replies });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'leadwarming', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const gate = await requireAiFeature(ctx, 'ai_lead_warming');
    if (gate) return gate;

    if (!can(ctx, 'automations.manage')) {
      return NextResponse.json({ error: 'Permission denied' }, { status: 403 });
    }

    const parsed = validateBody(leadWarmingReplyBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { message_id, reply_content, channel } = parsed.data;

    // Verify the message belongs to this tenant
    const [msg] = await db.select({ id: leadWarmingMessages.id })
      .from(leadWarmingMessages)
      .where(and(
        eq(leadWarmingMessages.id, message_id),
        eq(leadWarmingMessages.tenantId, ctx.tenantId)
      ))
      .limit(1);

    if (!msg) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 });
    }

    const analysis = await processIncomingReply({
      tenantId: ctx.tenantId,
      messageId: message_id,
      replyContent: reply_content,
      channel: channel || 'email',
    });

    if (!analysis) {
      return NextResponse.json({ error: 'Failed to analyze reply' }, { status: 500 });
    }

    return NextResponse.json({ ok: true, analysis }, { status: 201 });
 
 
  } catch (err) {
    return apiError(err);
  }
});
