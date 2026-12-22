/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError } from '@/lib/api-error';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { checkPublicRateLimit } from '@/lib/rate-limit-simple';
import { getSessionMessages, getVisitorSession, sendMessage } from '@/lib/chat';
import { maybeAnswerWithAi } from '@/lib/chat/ai-agent';
import { logError } from '@/lib/errors-server';
import { isEntityId } from '@/lib/id';
import { apiFail } from '@/lib/api/api-envelope';

/**
 * Public visitor half of the live-chat widget (#4763).
 *
 *   GET  /api/tenant/chat/widget/:sessionId/messages?visitorId=…
 *   POST /api/tenant/chat/widget/:sessionId/messages { visitorId, content }
 *
 * The visitor holds two unguessable values: the session id and the visitor id
 * it was created with. Both are required, and a wrong pair gets the same 404 as
 * a missing session. Responses project the message fields a visitor may see —
 * never tenantId, senderId or the session row.
 */

const visitorMessageSchema = z.object({
  visitorId: z.string().min(1).max(200),
  content: z.string().trim().min(1).max(2000),
});

type VisitorMessage = { id: string; senderType: string; content: string; createdAt: Date | null };

function project(message: VisitorMessage) {
  return {
    id: message.id,
    sender_type: message.senderType,
    content: message.content,
    created_at: message.createdAt,
  };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  try {
    const limited = await checkPublicRateLimit(request, { max: 120, windowMs: 60_000, prefix: 'chat-widget-poll' });
    if (limited) return limited;

    const { sessionId } = await params;
    const visitorId = new URL(request.url).searchParams.get('visitorId');
    if (!isEntityId(sessionId) || !visitorId) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Chat session not found'), { status: 404 });
    }

    const session = await getVisitorSession(sessionId, visitorId);
    if (!session) return NextResponse.json(apiFail('NOT_FOUND', 'Chat session not found'), { status: 404 });

    const messages = await getSessionMessages(sessionId, session.tenantId, 100);
    // The agent endpoint reads newest-first; the widget renders oldest-first.
    return NextResponse.json({ data: messages.reverse().map(project) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  try {
    const limited = await checkPublicRateLimit(request, { max: 30, windowMs: 60_000, prefix: 'chat-widget-send' });
    if (limited) return limited;

    const { sessionId } = await params;
    const validated = validateBody(visitorMessageSchema, await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;

    if (!isEntityId(sessionId)) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Chat session not found'), { status: 404 });
    }
    const session = await getVisitorSession(sessionId, validated.data.visitorId);
    if (!session) return NextResponse.json(apiFail('NOT_FOUND', 'Chat session not found'), { status: 404 });
    if (session.status === 'closed') {
      return NextResponse.json(apiFail('CONFLICT', 'Chat session is closed'), { status: 409 });
    }

    const result = await sendMessage({
      sessionId,
      tenantId: session.tenantId,
      content: validated.data.content,
      senderType: 'visitor',
    });
    if (!result.success) return NextResponse.json(apiFail('BAD_REQUEST', result.error ?? 'Message rejected'), { status: 400 });
    if (!result.message) return NextResponse.json(apiFail('INTERNAL_ERROR', 'Message was not stored'), { status: 500 });

    // #4691: an AI first answer for an unassigned session, in the background.
    // The visitor's 201 must not wait on the provider, the widget's next poll
    // picks the answer up, and any failure leaves the conversation for a human.
    void maybeAnswerWithAi({
      sessionId,
      tenantId: session.tenantId,
      visitorContent: validated.data.content,
    }).catch((err) => void logError({
      error: err,
      context: 'chat/widget ai-agent',
      tenantId: session.tenantId,
      level: 'warning',
    }));

    return NextResponse.json({ data: project(result.message) }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
