/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4762 slice 2: the provider-independent parts of mailbox sync.
 */
import { describe, it, expect } from 'vitest';
import { directionFor, mailboxAddressOf } from '@/lib/email-sync/sync';
import type { SyncedEmail } from '@/lib/email-sync/types';

const base: SyncedEmail = {
  providerMessageId: 'm1',
  providerThreadId: 't1',
  subject: 'Renewal',
  fromEmail: 'ada@example.test',
  toEmails: ['me@acme.test'],
  ccEmails: [],
  snippet: '',
  bodyText: '',
  bodyHtml: null,
  sentAt: null,
  isRead: true,
};

describe('#4762 mailbox sync helpers', () => {
  it('classifies direction from the mailbox address', () => {
    expect(directionFor('me@acme.test', 'me@acme.test')).toBe('outbound');
    expect(directionFor('ME@Acme.test', 'me@acme.test')).toBe('outbound');
    expect(directionFor('ada@example.test', 'me@acme.test')).toBe('inbound');
    expect(directionFor('ada@example.test', undefined)).toBe('inbound');
  });

  it('finds the mailbox among from/to/cc', () => {
    expect(mailboxAddressOf(base, 'me@acme.test')).toBe('me@acme.test');
    expect(mailboxAddressOf({ ...base, fromEmail: 'me@acme.test', toEmails: [] }, 'me@acme.test')).toBe('me@acme.test');
    expect(mailboxAddressOf({ ...base, toEmails: [], ccEmails: ['me@acme.test'] }, 'me@acme.test')).toBe('me@acme.test');
    expect(mailboxAddressOf(base, 'other@acme.test')).toBeUndefined();
    expect(mailboxAddressOf(base, undefined)).toBeUndefined();
  });
});
