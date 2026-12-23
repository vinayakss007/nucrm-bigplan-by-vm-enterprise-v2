/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Mailbox sync (#4762, slice 2).
 *
 * Pulls recent Gmail messages into `email_threads` / `email_messages`, links
 * the sender to a contact, and records the cursor on the mailbox integration.
 * Runs per tenant inside the cron sweep, so every query is tenant-scoped by the
 * RLS context.
 *
 * Idempotent: threads upsert on (mailbox, provider thread), messages insert
 * on-conflict-do-nothing on (tenant, provider message id). A failed message is
 * skipped and logged; one bad message never stops the mailbox.
 */
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/drizzle/db';
import { contacts, sequenceEnrollments } from '@/drizzle/schema';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { emailMessages, emailThreads, integrations } from '@/drizzle/schema';
import { logError } from '@/lib/errors-server';
import { analyzeReply } from '@/lib/lead-warming/reply-analyzer';
import { replyAnalysisMetadataPatch } from '@/lib/replies/analysis-metadata';
import { logger } from '@/lib/logger';
import { getMailboxIntegration, GMAIL_INTEGRATION_TYPE, type MailboxConfig } from './service';
import { mailProviderFor } from './provider';
import type { MailboxTokens, SyncedEmail } from './types';

export interface MailboxSyncResult {
  threads: number;
  messages: number;
  skipped: number;
  error?: string;
}

/** Which side of the conversation a message is on. */
export function directionFor(fromEmail: string, mailboxEmail: string | undefined): 'inbound' | 'outbound' {
  if (!mailboxEmail) return 'inbound';
  return fromEmail.toLowerCase() === mailboxEmail.toLowerCase() ? 'outbound' : 'inbound';
}

/** The first address on the message that belongs to this mailbox, if any. */
export function mailboxAddressOf(email: SyncedEmail, mailboxEmail: string | undefined): string | undefined {
  if (!mailboxEmail) return undefined;
  const owner = mailboxEmail.toLowerCase();
  const all = [email.fromEmail, ...email.toEmails, ...email.ccEmails].map((e) => e.toLowerCase());
  return all.includes(owner) ? mailboxEmail : undefined;
}

async function updateMailboxConfig(integrationId: string, config: MailboxConfig): Promise<void> {
  await db.update(integrations)
    .set({ config, updatedAt: new Date() })
    .where(eq(integrations.id, integrationId));
}

async function currentAccessToken(
  integration: { id: string; config: unknown },
  refresh: (refreshToken: string) => Promise<MailboxTokens>,
): Promise<{ token: string | null; config: MailboxConfig }> {
  const config = (integration.config ?? {}) as MailboxConfig;
  const expires = config.expiresAt ? new Date(config.expiresAt) : null;
  if (config.accessToken && (!expires || expires.getTime() > Date.now() + 60_000)) {
    return { token: config.accessToken, config };
  }
  if (!config.refreshToken) return { token: null, config };

  const refreshed = await refresh(config.refreshToken);
  const next: MailboxConfig = {
    ...config,
    accessToken: refreshed.accessToken,
    expiresAt: refreshed.expiresAt?.toISOString(),
  };
  await updateMailboxConfig(integration.id, next);
  return { token: refreshed.accessToken, config: next };
}

async function contactForEmail(tenantId: string, fromEmail: string): Promise<string | null> {
  if (!fromEmail) return null;
  const [contact] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(
      eq(contacts.tenantId, tenantId),
      sql`lower(${contacts.email}) = ${fromEmail.toLowerCase()}`,
      sql`${contacts.deletedAt} IS NULL`,
    ))
    .limit(1);
  return contact?.id ?? null;
}

/**
 * Should a synced message pause the contact's drip?
 *
 * Only a NEW inbound message from a known contact counts, and only when the
 * mailbox address is known: `directionFor` answers `inbound` for everything
 * when it isn't, so a sent mail would otherwise look like a reply and pause
 * the sequence it belongs to. Idempotent by construction: the caller filters
 * enrollments on `status = 'active'`.
 */
export function shouldPauseSequences(args: {
  direction: 'inbound' | 'outbound';
  isNewMessage: boolean;
  contactId: string | null;
  mailboxKnown: boolean;
}): boolean {
  return (
    args.mailboxKnown &&
    args.direction === 'inbound' &&
    args.isNewMessage &&
    Boolean(args.contactId)
  );
}

/**
 * Should a synced message get reply analysis (#4621)?
 *
 * Only a NEW inbound message with text: a re-sync would analyze (and pay)
 * twice, and outbound mail is not a reply.
 */
export function shouldAnalyzeReply(args: {
  direction: 'inbound' | 'outbound';
  isNewMessage: boolean;
  bodyText: string | null | undefined;
}): boolean {
  return args.direction === 'inbound' && args.isNewMessage && Boolean(args.bodyText?.trim());
}

/**
 * Classify an inbound reply and keep the result on the message (#4621).
 * Best-effort: `analyzeReply` has its own keyword fallback, and a storage
 * failure must never fail the mailbox sync.
 */
async function analyzeAndStoreReplyIntent(tenantId: string, messageId: string, bodyText: string): Promise<void> {
  try {
    const analysis = await analyzeReply({
      tenantId,
      replyContent: bodyText,
      originalMessageBody: '',
      channel: 'email',
    });
    const patch = replyAnalysisMetadataPatch(analysis);
    await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
      tx.update(emailMessages)
        .set({ metadata: sql`${emailMessages.metadata} || ${JSON.stringify(patch)}::jsonb` })
        .where(and(eq(emailMessages.id, messageId), eq(emailMessages.tenantId, tenantId))));
  } catch (err) {
    logger.warn('[email-sync] reply intent analysis failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function storeMessage(
  tenantId: string,
  mailboxId: string,
  mailboxEmail: string | undefined,
  email: SyncedEmail,
): Promise<{ threadStored: boolean; messageStored: boolean }> {
  const contactId = await contactForEmail(tenantId, email.fromEmail);
  const direction = directionFor(email.fromEmail, mailboxAddressOf(email, mailboxEmail));

  // Idempotency: a re-sync must not inflate the thread counters. The provider
  // id is the identity, and the partial unique index needs an explicit
  // predicate on every conflict clause.
  const [existingMessage] = await db
    .select({ id: emailMessages.id })
    .from(emailMessages)
    .where(and(
      eq(emailMessages.tenantId, tenantId),
      eq(emailMessages.providerMessageId, email.providerMessageId),
    ))
    .limit(1);
  const isNewMessage = !existingMessage;

  const [thread] = await db
    .insert(emailThreads)
    .values({
      tenantId,
      mailboxId,
      providerThreadId: email.providerThreadId,
      subject: email.subject || null,
      contactId,
      lastMessageAt: email.sentAt,
      messageCount: 1,
      unreadCount: email.isRead ? 0 : 1,
    })
    .onConflictDoUpdate({
      target: [emailThreads.mailboxId, emailThreads.providerThreadId],
      targetWhere: sql`${emailThreads.deletedAt} IS NULL`,
      set: {
        // Keep the newest subject/time, never overwrite a contact link with null.
        subject: sql`COALESCE(${email.subject || null}, ${emailThreads.subject})`,
        lastMessageAt: sql`GREATEST(COALESCE(${emailThreads.lastMessageAt}, ${email.sentAt}), ${email.sentAt})`,
        ...(isNewMessage ? {
          messageCount: sql`${emailThreads.messageCount} + 1`,
          unreadCount: sql`${emailThreads.unreadCount} + ${email.isRead ? 0 : 1}`,
        } : {}),
        contactId: sql`COALESCE(${emailThreads.contactId}, ${contactId})`,
        updatedAt: new Date(),
      },
    })
    .returning({ id: emailThreads.id });
  if (!thread) return { threadStored: false, messageStored: false };

  const [stored] = await db
    .insert(emailMessages)
    .values({
      tenantId,
      threadId: thread.id,
      mailboxId,
      providerMessageId: email.providerMessageId,
      direction,
      fromEmail: email.fromEmail,
      toEmails: email.toEmails,
      ccEmails: email.ccEmails,
      subject: email.subject || null,
      snippet: email.snippet || null,
      bodyText: email.bodyText || null,
      bodyHtml: email.bodyHtml,
      sentAt: email.sentAt,
      isRead: email.isRead,
    })
    .onConflictDoUpdate({
      target: [emailMessages.tenantId, emailMessages.providerMessageId],
      targetWhere: sql`${emailMessages.deletedAt} IS NULL`,
      // A re-synced message may have changed read state; nothing else is
      // rewritten from the provider.
      set: { isRead: email.isRead, updatedAt: new Date() },
    })
    .returning({ id: emailMessages.id });

  // A new inbound message is a reply: stop the drip exactly like the
  // WhatsApp path does, keeping it resumable instead of completing it.
  if (
    contactId &&
    shouldPauseSequences({ direction, isNewMessage, contactId, mailboxKnown: Boolean(mailboxEmail) })
  ) {
    await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
      tx
        .update(sequenceEnrollments)
        .set({ status: 'paused', updatedAt: new Date() })
        .where(and(
          eq(sequenceEnrollments.tenantId, tenantId),
          eq(sequenceEnrollments.contactId, contactId),
          eq(sequenceEnrollments.status, 'active'),
        )));
  }

  // The reply's intent is what the contact's conversation shows next to it.
  // One bounded analysis per new inbound message; never load-bearing.
  if (stored && shouldAnalyzeReply({ direction, isNewMessage, bodyText: email.bodyText })) {
    await analyzeAndStoreReplyIntent(tenantId, stored.id, email.bodyText ?? '');
  }

  return { threadStored: true, messageStored: isNewMessage };
}

/** Pull recent messages for one connected mailbox. */
export async function syncMailbox(
  tenantId: string,
  type: string = GMAIL_INTEGRATION_TYPE,
  options: { maxMessages?: number; lookbackDays?: number } = {},
): Promise<MailboxSyncResult> {
  const result: MailboxSyncResult = { threads: 0, messages: 0, skipped: 0 };
  const provider = mailProviderFor(type);
  if (!provider) return { ...result, error: `Unknown mailbox provider: ${type}` };

  const integration = await getMailboxIntegration(tenantId, type);
  if (!integration) return { ...result, error: 'Mailbox is not connected' };

  const { token, config } = await currentAccessToken(integration, provider.refresh);
  if (!token) return { ...result, error: 'Mailbox needs to be reconnected (no usable token)' };

  const after = config.lastSyncAt
    ? new Date(config.lastSyncAt)
    : new Date(Date.now() - (options.lookbackDays ?? 7) * 86_400_000);

  let messageIds: string[];
  try {
    messageIds = await provider.list(token, { after, maxResults: options.maxMessages ?? 25 });
  } catch (err) {
    void logError({ error: err, context: 'email-sync/list', tenantId });
    return { ...result, error: err instanceof Error ? err.message : 'Could not list messages' };
  }

  for (const id of messageIds) {
    try {
      const email = await provider.get(token, id);
      const stored = await storeMessage(tenantId, integration.id, config.emailAddress, email);
      if (stored.threadStored) result.threads++;
      if (stored.messageStored) result.messages++;
      else result.skipped++;
    } catch (err) {
      result.skipped++;
      void logError({ error: err, context: 'email-sync/message', tenantId, metadata: { messageId: id } });
    }
  }

  await updateMailboxConfig(integration.id, { ...config, lastSyncAt: new Date().toISOString() });
  return result;
}
