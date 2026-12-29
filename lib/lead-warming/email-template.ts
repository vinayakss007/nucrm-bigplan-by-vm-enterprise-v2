/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { generateUnsubscribeToken } from '@/lib/email/unsubscribe-token';
import { renderEmailLayout } from '@/lib/email/layout';
import { runtimeAppUrlEnv } from '@/lib/app-url';

// ── Email Template Wrapper ────────────────────────────────────────────────

/**
 * HMAC-signed unsubscribe URL for a contact, or null when no unsubscribe
 * secret is configured (the mail then carries a reply-to-unsubscribe line
 * instead of a dead link).
 */
export function unsubscribeUrl(contactId: string): string | null {
  try {
    const appUrl = runtimeAppUrlEnv() || 'https://app.nucrm.io';
    const token = generateUnsubscribeToken(contactId);
    return `${appUrl}/api/unsubscribe?contact=${encodeURIComponent(contactId)}&token=${token}`;
  } catch {
    return null;
  }
}

export function wrapInEmailTemplate(body: string, unsubLink: string | null): string {
  return renderEmailLayout({
    bodyHtml: body.replace(/\n/g, '<br>'),
    footerHtml: `You received this because you're a valued connection. ${
      unsubLink
        ? `<a href="${unsubLink}" style="color: #9ca3af; text-decoration: underline;">Unsubscribe</a>`
        : 'Reply to this email to unsubscribe.'
    }`,
  });
}
