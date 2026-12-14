/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { buildInboxSummaries, type InboxConversationRow, type InboxMessageRow } from '@/lib/whatsapp/inbox';

const at = (iso: string) => new Date(iso);

function conversation(overrides: Partial<InboxConversationRow> = {}): InboxConversationRow {
  return {
    id: 'conv-1',
    contactId: 'contact-1',
    contactName: 'Ada Lovelace',
    contactPhone: null,
    whatsappFrom: '15550001111',
    whatsappTo: '15550002222',
    lastMessageAt: at('2026-01-01T00:00:00Z'),
    messageCount: 3,
    ...overrides,
  };
}

function message(overrides: Partial<InboxMessageRow> = {}): InboxMessageRow {
  return {
    conversationId: 'conv-1',
    content: 'Hello',
    direction: 'inbound',
    status: 'received',
    createdAt: at('2026-01-02T00:00:00Z'),
    ...overrides,
  };
}

describe('buildInboxSummaries (#4620)', () => {
  it('keeps the first (newest) message per conversation and joins unread counts', () => {
    const [summary] = buildInboxSummaries(
      [conversation()],
      [
        message({ content: 'Newest' }),
        message({ content: 'Older', createdAt: at('2026-01-01T12:00:00Z') }),
      ],
      { 'conv-1': 4 },
    );

    expect(summary!.lastMessage?.content).toBe('Newest');
    expect(summary!.unread).toBe(4);
    expect(summary!.messageCount).toBe(3);
  });

  it('replies to the contact phone, else to the inbound number, else to the outbound number', () => {
    const [withPhone] = buildInboxSummaries(
      [conversation({ contactPhone: '+1 555 000 3333' })], [message()]);
    expect(withPhone!.replyTo).toBe('+1 555 000 3333');

    const [inbound] = buildInboxSummaries([conversation()], [message({ direction: 'inbound' })]);
    expect(inbound!.replyTo).toBe('15550001111');

    const [outbound] = buildInboxSummaries(
      [conversation({ contactId: null, contactName: null })],
      [message({ direction: 'outbound' })]);
    expect(outbound!.replyTo).toBe('15550002222');
  });

  it('sorts newest conversation first and tolerates a conversation with no messages', () => {
    const rows = buildInboxSummaries(
      [
        conversation({ id: 'old', lastMessageAt: at('2026-01-01T00:00:00Z') }),
        conversation({ id: 'quiet', lastMessageAt: null, contactPhone: '15550009999' }),
        conversation({ id: 'new', lastMessageAt: at('2026-02-01T00:00:00Z') }),
      ],
      [message({ conversationId: 'new', createdAt: at('2026-02-01T00:00:00Z') })],
    );

    expect(rows.map((r) => r.id)).toEqual(['new', 'old', 'quiet']);
    const quiet = rows.find((r) => r.id === 'quiet')!;
    expect(quiet.lastMessage).toBeNull();
    expect(quiet.lastMessageAt).toBeNull();
    expect(quiet.replyTo).toBe('15550009999');
  });
});
