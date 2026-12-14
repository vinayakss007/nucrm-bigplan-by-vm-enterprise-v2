/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * One client-facing conversation per contact.
 *
 * The contact page used to show each channel in its own tab: email sends in
 * one place, WhatsApp in another, warming touches and their AI-analysed
 * replies in a third. A reply that mattered was therefore something the user
 * had to go looking for. This module gives the four sources one chronological
 * stream with a shared shape, and the merge is pure so the ordering and
 * pagination rules are testable without a database.
 *
 * Sources (all already tenant-scoped by the route's RLS context):
 *   - `email_log`            outbound email
 *   - `whatsapp_messages`    inbound and outbound WhatsApp
 *   - `lead_warming_messages` outbound warming touches (email / WhatsApp / SMS)
 *   - `lead_warming_replies` inbound replies, carrying the AI intent analysis
 *   - `email_tracking`       opens and clicks
 *   - `call_logs`            calls with notes and duration
 *   - `meetings`             meetings on the record
 *   - `chat_messages`        website chat from a converted session
 *   - `sequence_step_logs`   automated sequence sends
 */

export type ConversationChannel = 'email' | 'whatsapp' | 'sms' | 'call' | 'meeting' | 'chat' | 'sequence';
export type ConversationDirection = 'inbound' | 'outbound';
export type ConversationSource =
  | 'email'
  | 'whatsapp'
  | 'lead_warming'
  | 'lead_warming_reply'
  | 'email_tracking'
  | 'call'
  | 'meeting'
  | 'chat'
  | 'sequence';

export interface ConversationEntry {
  id: string;
  source: ConversationSource;
  channel: ConversationChannel;
  direction: ConversationDirection;
  subject: string | null;
  body: string;
  status: string | null;
  /** ISO-8601. Entries without a parseable timestamp are dropped by the merge. */
  occurredAt: string;
  /** Reply analysis, present on inbound warming replies. */
  intent?: string | null;
  sentiment?: string | null;
  aiSummary?: string | null;
  suggestedAction?: string | null;
}

export interface ConversationPage {
  data: ConversationEntry[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export const CONVERSATION_DEFAULT_LIMIT = 50;
export const CONVERSATION_MAX_LIMIT = 200;

/** A stored channel string, narrowed to the three this product actually sends. */
export function normalizeConversationChannel(value: string | null | undefined): ConversationChannel {
  return value === 'whatsapp' || value === 'sms' ? value : 'email';
}

/** A stored direction, defaulting to outbound for rows that predate the column value. */
export function normalizeConversationDirection(value: string | null | undefined): ConversationDirection {
  return value === 'inbound' ? 'inbound' : 'outbound';
}

/**
 * Merge the per-source rows into one newest-first page.
 *
 * Rows with no parseable `occurredAt` are dropped rather than rendered as
 * "Invalid Date" (the same rule the contact timeline applies). Equal timestamps
 * keep a deterministic order by `source:id`, so paginating two calls cannot
 * show the same row twice or skip one.
 *
 * `total` counts what was merged. The route caps how many rows it reads per
 * source, so on a contact with more than the cap in one source `total` is a
 * floor, never an overstatement.
 */
export function mergeConversationEntries(
  entries: readonly ConversationEntry[],
  { limit, offset }: { limit: number; offset: number },
): ConversationPage {
  const safeLimit = Math.min(
    Math.max(1, Number.isFinite(limit) ? Math.trunc(limit) : CONVERSATION_DEFAULT_LIMIT),
    CONVERSATION_MAX_LIMIT,
  );
  const safeOffset = Math.max(0, Number.isFinite(offset) ? Math.trunc(offset) : 0);

  const ordered = entries
    .map((entry) => ({ entry, time: Date.parse(entry.occurredAt) }))
    .filter((row) => Number.isFinite(row.time))
    .sort((a, b) => b.time - a.time || `${a.entry.source}:${a.entry.id}`.localeCompare(`${b.entry.source}:${b.entry.id}`))
    .map((row) => row.entry);

  const data = ordered.slice(safeOffset, safeOffset + safeLimit);

  return {
    data,
    total: ordered.length,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + data.length < ordered.length,
  };
}
