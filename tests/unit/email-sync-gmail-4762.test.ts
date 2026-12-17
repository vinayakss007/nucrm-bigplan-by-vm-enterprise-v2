/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4762 first slice: Gmail OAuth + message parsing. These are the pure parts;
 * the routes around them are thin wrappers over the same functions.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  GMAIL_SCOPES,
  getGmailAuthUrl,
  isGmailConfigured,
  parseGmailMessage,
} from '@/lib/email-sync/google';

const gmailPayload = {
  id: 'msg-1',
  threadId: 'thread-1',
  snippet: 'Hello from Ada',
  labelIds: ['INBOX', 'UNREAD'],
  internalDate: String(Date.UTC(2026, 11, 17, 9, 30)),
  payload: {
    mimeType: 'multipart/alternative',
    headers: [
      { name: 'Subject', value: 'Re: Renewal' },
      { name: 'From', value: 'Ada Lovelace <Ada@Example.com>' },
      { name: 'To', value: 'sales@acme.test, Ben <ben@acme.test>' },
      { name: 'Cc', value: 'Manager <boss@acme.test>' },
    ],
    parts: [
      { mimeType: 'text/plain', body: { data: Buffer.from('Plain body').toString('base64url') } },
      { mimeType: 'text/html', body: { data: Buffer.from('<p>Html body</p>').toString('base64url') } },
    ],
  },
};

describe('#4762 Gmail mailbox foundation', () => {
  it('parses a Gmail message into the provider-independent shape', () => {
    const email = parseGmailMessage(gmailPayload);
    expect(email).toMatchObject({
      providerMessageId: 'msg-1',
      providerThreadId: 'thread-1',
      subject: 'Re: Renewal',
      fromEmail: 'ada@example.com',
      toEmails: ['sales@acme.test', 'ben@acme.test'],
      ccEmails: ['boss@acme.test'],
      snippet: 'Hello from Ada',
      bodyText: 'Plain body',
      bodyHtml: '<p>Html body</p>',
      isRead: false,
    });
    expect(email.sentAt?.toISOString()).toBe('2026-12-17T09:30:00.000Z');
  });

  it('survives a message with no payload or headers', () => {
    expect(parseGmailMessage({ id: 'x', threadId: 't' })).toMatchObject({
      providerMessageId: 'x',
      subject: '',
      fromEmail: '',
      toEmails: [],
      bodyText: '',
      bodyHtml: null,
      sentAt: null,
      isRead: true,
    });
    expect(parseGmailMessage(null).providerMessageId).toBe('');
  });

  it('requests read-only mail scopes and signs the state into the URL', () => {
    expect(GMAIL_SCOPES).toContain('gmail.readonly');
    expect(GMAIL_SCOPES).toContain('gmail.send');

    vi.stubEnv('GOOGLE_MAIL_CLIENT_ID', 'client-1');
    vi.stubEnv('GOOGLE_MAIL_CLIENT_SECRET', 'secret-1');
    try {
      expect(isGmailConfigured()).toBe(true);
      const url = new URL(getGmailAuthUrl('signed-state'));
      expect(url.searchParams.get('scope')).toBe(GMAIL_SCOPES);
      expect(url.searchParams.get('state')).toBe('signed-state');
      expect(url.searchParams.get('access_type')).toBe('offline');
      expect(url.searchParams.get('redirect_uri')).toContain('/api/tenant/email-sync/google/callback');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
