/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Synced mailbox storage (#4762).
 *
 * One thread row per provider thread per mailbox, one message row per provider
 * message. Both are tenant-scoped and soft-deletable like every CRM table; the
 * sync upserts on the provider ids, so re-running it is idempotent.
 */
import { pgTable, uuid, text, timestamp, boolean, integer, jsonb, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { integrations } from './comm';
import { contacts } from './crm';
import * as utils from './utils';

export const emailThreads = pgTable('email_threads', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  mailboxId: uuid('mailbox_id').notNull().references(() => integrations.id, { onDelete: 'cascade' }),
  providerThreadId: text('provider_thread_id').notNull(),
  subject: text('subject'),
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
  messageCount: integer('message_count').notNull().default(0),
  unreadCount: integer('unread_count').notNull().default(0),
  ...utils.lifecycle(),
}, (table) => ({
  tenantIdx: index('idx_email_threads_tenant').on(table.tenantId),
  mailboxProviderIdx: uniqueIndex('uq_email_threads_mailbox_provider').on(table.mailboxId, table.providerThreadId).where(sql`${table.deletedAt} IS NULL`),
  contactIdx: index('idx_email_threads_contact').on(table.tenantId, table.contactId),
}));

export const emailMessages = pgTable('email_messages', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  threadId: uuid('thread_id').notNull().references(() => emailThreads.id, { onDelete: 'cascade' }),
  mailboxId: uuid('mailbox_id').notNull().references(() => integrations.id, { onDelete: 'cascade' }),
  providerMessageId: text('provider_message_id').notNull(),
  direction: text('direction').notNull().default('inbound'),
  fromEmail: text('from_email').notNull(),
  toEmails: jsonb('to_emails').notNull().default([]),
  ccEmails: jsonb('cc_emails').notNull().default([]),
  subject: text('subject'),
  snippet: text('snippet'),
  bodyText: text('body_text'),
  bodyHtml: text('body_html'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  isRead: boolean('is_read').notNull().default(false),
  /** Reply analysis of an inbound message (#4621): intent, sentiment, summary. */
  metadata: jsonb('metadata').default({}),
  ...utils.lifecycle(),
}, (table) => ({
  tenantIdx: index('idx_email_messages_tenant').on(table.tenantId),
  providerMessageIdx: uniqueIndex('uq_email_messages_tenant_provider').on(table.tenantId, table.providerMessageId).where(sql`${table.deletedAt} IS NULL`),
  threadIdx: index('idx_email_messages_thread').on(table.threadId, table.sentAt),
}));
