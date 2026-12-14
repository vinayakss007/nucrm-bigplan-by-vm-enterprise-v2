/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import {
  mergeConversationEntries,
  normalizeConversationChannel,
  normalizeConversationDirection,
  type ConversationEntry,
} from '@/lib/conversations/merge';

function entry(
  overrides: Partial<ConversationEntry> & Pick<ConversationEntry, 'id' | 'occurredAt'>,
): ConversationEntry {
  return {
    source: 'email',
    channel: 'email',
    direction: 'outbound',
    subject: null,
    body: '',
    status: null,
    ...overrides,
  };
}

describe('mergeConversationEntries', () => {
  it('merges every source into one newest-first stream', () => {
    const page = mergeConversationEntries([
      entry({ id: 'e1', source: 'email', occurredAt: '2026-01-01T00:00:00Z' }),
      entry({ id: 'w1', source: 'whatsapp', channel: 'whatsapp', direction: 'inbound', occurredAt: '2026-01-03T00:00:00Z' }),
      entry({ id: 'r1', source: 'lead_warming_reply', direction: 'inbound', occurredAt: '2026-01-02T00:00:00Z' }),
      entry({ id: 'm1', source: 'lead_warming', occurredAt: '2026-01-04T00:00:00Z' }),
    ], { limit: 50, offset: 0 });

    expect(page.data.map((row) => row.id)).toEqual(['m1', 'w1', 'r1', 'e1']);
    expect(page.total).toBe(4);
    expect(page.hasMore).toBe(false);
  });

  it('keeps a deterministic order for equal timestamps, so pages cannot overlap or skip', () => {
    const same = '2026-01-01T00:00:00Z';
    const first = mergeConversationEntries([
      entry({ id: 'b', source: 'whatsapp', occurredAt: same }),
      entry({ id: 'a', source: 'email', occurredAt: same }),
    ], { limit: 1, offset: 0 });
    const second = mergeConversationEntries([
      entry({ id: 'b', source: 'whatsapp', occurredAt: same }),
      entry({ id: 'a', source: 'email', occurredAt: same }),
    ], { limit: 1, offset: 1 });

    expect(first.data.map((row) => row.id)).toEqual(['a']);
    expect(second.data.map((row) => row.id)).toEqual(['b']);
  });

  it('drops entries without a parseable timestamp rather than rendering an invalid date', () => {
    const page = mergeConversationEntries([
      entry({ id: 'ok', occurredAt: '2026-01-01T00:00:00Z' }),
      entry({ id: 'bad', occurredAt: '' }),
      entry({ id: 'worse', occurredAt: 'not-a-date' }),
    ], { limit: 50, offset: 0 });

    expect(page.data.map((row) => row.id)).toEqual(['ok']);
    expect(page.total).toBe(1);
  });

  it('paginates the merged stream and reports whether more remains', () => {
    const entries = Array.from({ length: 5 }, (_, i) => entry({
      id: `row-${i}`,
      occurredAt: `2026-01-0${i + 1}T00:00:00Z`,
    }));

    const page = mergeConversationEntries(entries, { limit: 2, offset: 2 });
    expect(page.data.map((row) => row.id)).toEqual(['row-2', 'row-1']);
    expect(page.total).toBe(5);
    expect(page.limit).toBe(2);
    expect(page.offset).toBe(2);
    expect(page.hasMore).toBe(true);
  });

  it('clamps a limit above the maximum and a negative offset', () => {
    const page = mergeConversationEntries(
      [entry({ id: 'a', occurredAt: '2026-01-01T00:00:00Z' })],
      { limit: 10_000, offset: -5 },
    );
    expect(page.limit).toBe(200);
    expect(page.offset).toBe(0);
    expect(page.data).toHaveLength(1);
  });

  it('answers an empty stream with an empty page', () => {
    const page = mergeConversationEntries([], { limit: 50, offset: 0 });
    expect(page).toEqual({ data: [], total: 0, limit: 50, offset: 0, hasMore: false });
  });
});

describe('conversation value normalisation', () => {
  it('keeps the three supported channels and defaults anything else to email', () => {
    expect(normalizeConversationChannel('whatsapp')).toBe('whatsapp');
    expect(normalizeConversationChannel('sms')).toBe('sms');
    expect(normalizeConversationChannel('email')).toBe('email');
    expect(normalizeConversationChannel('carrier-pigeon')).toBe('email');
    expect(normalizeConversationChannel(null)).toBe('email');
  });

  it('only calls a stored direction inbound when it says so', () => {
    expect(normalizeConversationDirection('inbound')).toBe('inbound');
    expect(normalizeConversationDirection('outbound')).toBe('outbound');
    expect(normalizeConversationDirection(null)).toBe('outbound');
  });
});
