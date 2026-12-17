/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4762: Outlook/Microsoft Graph provider behind the same sync loop as Gmail.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  OUTLOOK_SCOPES,
  getOutlookAuthUrl,
  isOutlookConfigured,
  mapGraphMessage,
} from '@/lib/email-sync/outlook';

describe('#4762 Outlook mailbox provider', () => {
  it('maps a Graph message to the shared shape', () => {
    const email = mapGraphMessage({
      id: 'm1',
      conversationId: 'c1',
      subject: 'Renewal',
      from: { emailAddress: { address: 'Ada@Example.com' } },
      toRecipients: [{ emailAddress: { address: 'Sales@Acme.test' } }],
      ccRecipients: [{ emailAddress: { address: 'boss@acme.test' } }],
      body: { contentType: 'html', content: '<p>Hi</p>' },
      bodyPreview: 'Hi',
      receivedDateTime: '2026-12-17T09:30:00Z',
      isRead: false,
    });

    expect(email).toMatchObject({
      providerMessageId: 'm1',
      providerThreadId: 'c1',
      subject: 'Renewal',
      fromEmail: 'ada@example.com',
      toEmails: ['sales@acme.test'],
      ccEmails: ['boss@acme.test'],
      bodyText: '',
      bodyHtml: '<p>Hi</p>',
      isRead: false,
    });
    expect(email.sentAt?.toISOString()).toBe('2026-12-17T09:30:00.000Z');
  });

  it('handles plain text and missing fields', () => {
    expect(mapGraphMessage({ body: { contentType: 'text', content: 'hello' } })).toMatchObject({
      bodyText: 'hello',
      bodyHtml: null,
      fromEmail: '',
      toEmails: [],
    });
    expect(mapGraphMessage(null).providerMessageId).toBe('');
  });

  it('builds the Microsoft auth URL with mail scopes', () => {
    vi.stubEnv('OUTLOOK_MAIL_CLIENT_ID', 'client-1');
    vi.stubEnv('OUTLOOK_MAIL_CLIENT_SECRET', 'secret-1');
    try {
      expect(isOutlookConfigured()).toBe(true);
      const url = new URL(getOutlookAuthUrl('signed'));
      expect(url.hostname).toBe('login.microsoftonline.com');
      expect(url.searchParams.get('scope')).toBe(OUTLOOK_SCOPES);
      expect(url.searchParams.get('state')).toBe('signed');
      expect(url.searchParams.get('redirect_uri')).toContain('/api/tenant/email-sync/outlook/callback');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
