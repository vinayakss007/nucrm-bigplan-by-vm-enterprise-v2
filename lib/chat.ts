/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Live Chat Module
 *
 * Provides real-time chat session management for visitor-to-agent communication.
 * Uses polling-based approach (no WebSocket needed at API layer).
 * Gated to the 'service-helpdesk' module.
 */
import { db } from '@/drizzle/db';
import { chatSessions, chatMessages } from '@/drizzle/schema/chat';
import { eq, and, desc } from 'drizzle-orm';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { captureLead } from '@/lib/leads/capture';

// ── Types ──────────────────────────────────────────────

export interface CreateSessionOptions {
  visitorId: string;
  tenantId: string;
  visitorName?: string;
  visitorEmail?: string;
  channel?: string;
}

export interface SendMessageOptions {
  sessionId: string;
  tenantId: string;
  content: string;
  senderType: 'visitor' | 'agent' | 'bot';
  senderId?: string;
}

// ── Core Functions ─────────────────────────────────────

/**
 * Create a new chat session for a visitor.
 */
export async function createChatSession(options: CreateSessionOptions) {
  const [session] = await db.insert(chatSessions).values({
    visitorId: options.visitorId,
    tenantId: options.tenantId,
    visitorName: options.visitorName || null,
    visitorEmail: options.visitorEmail || null,
    channel: options.channel || 'web',
    status: 'waiting',
  }).returning();

  return session!;
}

/**
 * Resolve a widget session from the two credentials the visitor holds (#4763):
 * the session id and the visitor id it was created with. A wrong pair answers
 * null, so the caller can return the same 404 as a missing session instead of
 * becoming an existence oracle.
 */
export async function getVisitorSession(sessionId: string, visitorId: string) {
  return db.query.chatSessions.findFirst({
    where: and(
      eq(chatSessions.id, sessionId),
      eq(chatSessions.visitorId, visitorId),
    ),
    columns: { id: true, tenantId: true, status: true },
  });
}

/**
 * Send a message in a chat session.
 */
export async function sendMessage(options: SendMessageOptions) {
  // Verify session exists and belongs to tenant
  const session = await db.query.chatSessions.findFirst({
    where: and(
      eq(chatSessions.id, options.sessionId),
      eq(chatSessions.tenantId, options.tenantId)
    ),
    columns: { id: true, status: true },
  });

  if (!session) {
    return { success: false, error: 'Session not found' };
  }

  if (session.status === 'closed') {
    return { success: false, error: 'Session is closed' };
  }

  // Insert message and update session status atomically
  const message = await db.transaction(async (tx) => {
    const [m] = await tx.insert(chatMessages).values({
      sessionId: options.sessionId,
      tenantId: options.tenantId,
      senderType: options.senderType,
      senderId: options.senderId || null,
      content: options.content,
    }).returning();

    // If session is in 'waiting' and agent sends, move to 'active'
    if (session.status === 'waiting' && options.senderType === 'agent') {
      await tx.update(chatSessions)
        .set({ status: 'active' })
        .where(eq(chatSessions.id, options.sessionId));
    }

    return m!;
  });

  return { success: true, message };
}

/**
 * Assign an agent to a chat session.
 */
export async function assignAgent(sessionId: string, agentId: string, tenantId: string) {
  const session = await db.query.chatSessions.findFirst({
    where: and(
      eq(chatSessions.id, sessionId),
      eq(chatSessions.tenantId, tenantId)
    ),
    columns: { id: true, status: true },
  });

  if (!session) {
    return { success: false, error: 'Session not found' };
  }

  await db.update(chatSessions)
    .set({ assignedTo: agentId, status: 'active' })
    .where(eq(chatSessions.id, sessionId));

  return { success: true };
}

/**
 * Close a chat session.
 */
export async function closeChatSession(sessionId: string, tenantId: string) {
  const session = await db.query.chatSessions.findFirst({
    where: and(
      eq(chatSessions.id, sessionId),
      eq(chatSessions.tenantId, tenantId)
    ),
    columns: { id: true },
  });

  if (!session) {
    return { success: false, error: 'Session not found' };
  }

  await db.update(chatSessions)
    .set({ status: 'closed' })
    .where(eq(chatSessions.id, sessionId));

  return { success: true };
}

/**
 * Convert a chat session into a CRM lead (and its linked contact).
 *
 * #4623: this used to insert a CONTACT, store its id in
 * `chat_sessions.converted_lead_id` and return it as `leadId` — column, return
 * value and record all disagreed, and the visitor never entered the lead
 * pipeline. It now captures a real lead through the shared adapter and stores
 * that lead id. The work runs in the tenant's RLS context: the old bare
 * transaction could not even read the session under FORCE RLS.
 */
export async function convertChatToLead(sessionId: string, tenantId: string, actorId?: string) {
  return withTenantContext(tenantId, actorId || NO_USER_SENTINEL, async (tx) => {
    const session = await tx.query.chatSessions.findFirst({
      where: and(
        eq(chatSessions.id, sessionId),
        eq(chatSessions.tenantId, tenantId)
      ),
    });

    if (!session) {
      return { success: false, error: 'Session not found' };
    }

    if (session.convertedLeadId) {
      return { success: false, error: 'Session already converted', leadId: session.convertedLeadId };
    }

    const name = session.visitorName?.trim() || 'Chat Visitor';
    const [firstName, ...rest] = name.split(/\s+/);

    const captured = await captureLead(tx, {
      tenantId,
      source: 'live_chat',
      email: session.visitorEmail,
      firstName,
      lastName: rest.join(' ') || null,
      assignedTo: session.assignedTo ?? null,
      actorId: actorId ?? null,
      payload: { chat_session_id: sessionId, channel: session.channel ?? 'web' },
    });

    await tx.update(chatSessions)
      .set({ convertedLeadId: captured.leadId, updatedAt: new Date() })
      .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.tenantId, tenantId)));

    return { success: true, leadId: captured.leadId, contactId: captured.contactId };
  });
}

/**
 * Get messages for a session (polling endpoint support).
 */
export async function getSessionMessages(sessionId: string, tenantId: string, limit = 50) {
  const messages = await db.select()
    .from(chatMessages)
    .where(and(
      eq(chatMessages.sessionId, sessionId),
      eq(chatMessages.tenantId, tenantId)
    ))
    .orderBy(desc(chatMessages.createdAt))
    .limit(limit);

  return messages;
}
